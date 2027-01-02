/** Which plan a date moved ahead belongs to, through the real resolver. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalPlacementAssignment } from '../engine/models';
import { EXTERNAL_PLAN_SCHEMA, type ExternalTrainingPlan } from '../engine/models';

const store = vi.hoisted(() => ({
    plans: {} as Record<string, { revisions: Record<number, unknown>; header: unknown; activations: unknown[];
        overlay?: Record<number, unknown[]> }>,
}));
vi.mock('../firebase', () => ({ getDb: vi.fn(), db: {}, auth: {} }));
vi.mock('../services/externalPlanService', async importOriginal => {
    const available = (data: unknown) => ({ status: 'AVAILABLE', data, revision: 'r' });
    return {
        ...await importOriginal<typeof import('../services/externalPlanService')>(),
        externalPlanService: {
            listPlanIds: async () => available(Object.keys(store.plans)),
            getHeaderState: async (_u: string, id: string) => available(store.plans[id].header),
            getActivationState: async (_u: string, id: string) => available(store.plans[id].activations),
            getRevisionState: async (_u: string, id: string, revision: number) => available(store.plans[id].revisions[revision]),
            getPlacementState: async (_u: string, id: string, revision: number) => {
                const assignments = store.plans[id].overlay?.[revision];
                return assignments ? available({ userId: 'u', planId: id, revision, assignments, updatedAt: 'u' }) : { status: 'MISSING' };
            },
            getPlacementMeta: async () => null,
        },
    };
});
vi.mock('../services/fixedActivityService', () => ({ fixedActivityService: {
    getActivitiesInRangeState: vi.fn(async () => ({ status: 'AVAILABLE', data: [] })) } }));
vi.mock('./shiftEvidence', async importOriginal => ({
    ...await importOriginal<typeof import('./shiftEvidence')>(), readExecutions: vi.fn(async () => []),
}));

import { computeContentHash } from '../services/externalPlanService';
import { readShiftState, readUpcomingPlan } from './shiftState';

const plan = (planId: string, revision: number, startDate: string, weekCount = 1): ExternalTrainingPlan => ({
    schema: EXTERNAL_PLAN_SCHEMA, planId, revision, title: planId, startDate, weekCount,
    sessions: [{ id: 'a', title: 'A', priority: 'key',
        placement: { week: 1, preferredDay: 'monday', flexibility: 'preferred', ifMissed: 'carry_forward' },
        gating: { modality: 'cycling', intensity: 'easy', durationMin: 45, durationMax: 60, environment: 'either', equipment: [] },
        prescription: { summary: 'A' } }],
});

async function seed(planId: string, revisions: ExternalTrainingPlan[], importedAt: string, overlay?: Record<number, ExternalPlacementAssignment[]>) {
    const hashes = await Promise.all(revisions.map(item => computeContentHash(item as never)));
    const latest = revisions[revisions.length - 1];
    store.plans[planId] = {
        revisions: Object.fromEntries(revisions.map(item => [item.revision, item])), overlay,
        header: { userId: 'u', planId, revision: latest.revision, title: planId, startDate: latest.startDate, weekCount: latest.weekCount,
            contentHash: hashes[hashes.length - 1], importedAt, supersededFrom: latest.startDate, updatedAt: importedAt },
        activations: revisions.map((item, index) => ({ userId: 'u', planId, revision: item.revision, contentHash: hashes[index],
            effectiveFrom: item.startDate, activatedAt: importedAt })),
    };
}

const moved = (date: string, status: ExternalPlacementAssignment['status'] = 'moved') =>
    [{ sessionId: 'a', date, status, movedFrom: '2027-01-18' }];
const aheadOn = async (today: string) => {
    const read = await readShiftState('u', today, { askAboutActivities: false });
    if (read.kind !== 'ready') throw new Error(read.kind);
    return [read.state.active.plan.planId, ...read.state.input.movedAhead ?? []];
};

beforeEach(() => { store.plans = {}; });

describe('who answers for a date moved ahead', () => {
    const later = [plan('block', 1, '2027-01-04'), plan('block', 2, '2027-01-18', 2)];

    it('is this revision when an earlier one had already ended', async () => {
        await seed('block', later, '2027-01-01T00:00:00Z', { 2: moved('2027-01-16') });
        expect(await aheadOn('2027-01-17')).toEqual(['block', 'a']);
    });

    it('is another plan when that plan covers the date', async () => {
        await seed('block', [plan('block', 1, '2027-01-18', 2)], '2027-01-02T00:00:00Z', { 1: moved('2027-01-16') });
        await seed('other', [plan('other', 1, '2027-01-11')], '2027-01-01T00:00:00Z');
        expect(await aheadOn('2027-01-19')).toEqual(['block']);
    });

    it('counts as current, not also upcoming, once the moved-ahead session is done', async () => {
        await seed('block', [plan('block', 1, '2027-01-18', 2)], '2027-01-01T00:00:00Z', { 1: moved('2027-01-16', 'completed') });
        expect(await readUpcomingPlan('u', '2027-01-16')).toEqual({ status: 'MISSING' });
    });
});
