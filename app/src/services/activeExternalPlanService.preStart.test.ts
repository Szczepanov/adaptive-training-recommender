import { describe, expect, it, vi } from 'vitest';
import { EXTERNAL_PLAN_SCHEMA, type ExternalPlacementAssignment, type ExternalPlanHeader, type ExternalTrainingPlan } from '../engine/models';
import { ActiveExternalPlanService } from './activeExternalPlanService';
import { computeContentHash, type ExternalPlanService } from './externalPlanService';

const plan = (planId: string, startDate: string): ExternalTrainingPlan => ({
    schema: EXTERNAL_PLAN_SCHEMA, planId, revision: 1, title: planId, startDate, weekCount: 2,
    sessions: [{ id: `${planId}-a`, title: 'A', priority: 'key',
        placement: { week: 1, preferredDay: 'monday', flexibility: 'preferred', ifMissed: 'drop' },
        gating: { modality: 'cycling', intensity: 'easy', durationMin: 45, durationMax: 60, environment: 'either', equipment: [] },
        prescription: { summary: 'A' } }],
});

interface Stored { plan: ExternalTrainingPlan; importedAt: string; effectiveFrom?: string; overlay?: ExternalPlacementAssignment[] | 'invalid' }

async function serviceFor(stored: Stored[]) {
    const byId = new Map(stored.map(item => [item.plan.planId, item]));
    const headers = new Map(await Promise.all(stored.map(async item => [item.plan.planId, {
        userId: 'u1', planId: item.plan.planId, revision: 1, title: item.plan.title, startDate: item.plan.startDate, weekCount: 2,
        contentHash: await computeContentHash(item.plan as never), importedAt: item.importedAt,
        supersededFrom: item.effectiveFrom ?? item.plan.startDate, updatedAt: item.importedAt,
    } as ExternalPlanHeader] as const)));
    const getPlacementState = vi.fn(async (_user: string, planId: string) => {
        const { overlay } = byId.get(planId)!;
        if (!overlay) return { status: 'MISSING' };
        if (overlay === 'invalid') return { status: 'INVALID', issues: [{ code: 'schema', documentPath: 'x' }] };
        return { status: 'AVAILABLE', revision: 'r', data: { userId: 'u1', planId, revision: 1, assignments: overlay, updatedAt: 'u' } };
    });
    const service = new ActiveExternalPlanService({
        listPlanIds: vi.fn(async () => ({ status: 'AVAILABLE', data: [...byId.keys()], revision: null })),
        getHeaderState: vi.fn(async (_user: string, planId: string) => ({ status: 'AVAILABLE', data: headers.get(planId), revision: null })),
        getActivationState: vi.fn(async () => ({ status: 'AVAILABLE', data: [], revision: null })),
        getRevisionState: vi.fn(async (_user: string, planId: string) => ({ status: 'AVAILABLE', data: byId.get(planId)!.plan, revision: '1' })),
        getPlacementState,
    } as unknown as ExternalPlanService);
    return { service, getPlacementState };
}

const moved = (planId: string, date: string): ExternalPlacementAssignment[] =>
    [{ sessionId: `${planId}-a`, date, status: 'moved', movedFrom: '2027-01-04' }];
const upcoming = (overrides: Partial<Stored> = {}): Stored => ({
    plan: plan('next-block', '2027-01-04'), importedAt: '2027-01-01T08:00:00Z', overlay: moved('next-block', '2027-01-02'), ...overrides,
});
const governing = async (service: ActiveExternalPlanService, date: string, degradeInvalidPlacement = false) => {
    const state = await service.getActivePlanState('u1', date, [], { degradeInvalidPlacement });
    return state.status === 'AVAILABLE' ? state.data.plan.planId : state.status;
};

describe('a session moved ahead of the plan start', () => {
    it('is governed by its plan on exactly the day it was moved to', async () => {
        const { service } = await serviceFor([upcoming()]);
        expect(await governing(service, '2027-01-02')).toBe('next-block');
        expect(await governing(service, '2027-01-03')).toBe('MISSING');
        const state = await service.getActivePlanState('u1', '2027-01-02');
        expect(state.status === 'AVAILABLE' && state.data.placed.map(item => item.date)).toEqual(['2027-01-02']);
    });

    it('never takes a day another plan governs', async () => {
        const { service } = await serviceFor([upcoming(), { plan: plan('current-block', '2026-12-28'), importedAt: '2026-12-20T08:00:00Z' }]);
        expect(await governing(service, '2027-01-02')).toBe('current-block');
    });

    it('reaches six days back and no further, without reading overlays outside that window', async () => {
        const six = await serviceFor([upcoming({ overlay: moved('next-block', '2026-12-29') })]);
        expect(await governing(six.service, '2026-12-29')).toBe('next-block');
        const seven = await serviceFor([upcoming({ overlay: moved('next-block', '2026-12-28') })]);
        expect(await governing(seven.service, '2026-12-28')).toBe('MISSING');
        expect(seven.getPlacementState).not.toHaveBeenCalled();
    });

    it('is measured from the day the newest revision takes effect when that is later than its start', async () => {
        const { service } = await serviceFor([upcoming({ plan: plan('next-block', '2026-12-28'), effectiveFrom: '2027-01-04' })]);
        expect(await governing(service, '2027-01-02')).toBe('next-block');
    });

    it('fails closed on an unreadable overlay only where nothing else governs', async () => {
        const alone = await serviceFor([upcoming({ overlay: 'invalid' })]);
        expect(await governing(alone.service, '2027-01-02')).toBe('INVALID');
        expect(await governing(alone.service, '2027-01-02', true)).toBe('MISSING');
        const covered = await serviceFor([upcoming({ overlay: 'invalid' }),
            { plan: plan('current-block', '2026-12-28'), importedAt: '2026-12-20T08:00:00Z' }]);
        expect(await governing(covered.service, '2027-01-02')).toBe('current-block');
    });
});

describe('the occupancy a plan was resolved with', () => {
    it.each(['2027-01-02', '2027-01-04'])('is kept on the active plan for %s, for whoever resolves it again', async date => {
        const { service } = await serviceFor([upcoming()]);
        const fixed = [{ date: '2027-01-08', isCompleted: false }] as never[];
        const state = await service.getActivePlanState('u1', date, fixed);
        expect(state.status === 'AVAILABLE' && state.data.fixedActivities).toEqual(fixed);
    });
});

describe('a read failure among plans holding a date ahead of their start', () => {
    const older = () => upcoming({ plan: plan('older-block', '2027-01-04'), importedAt: '2026-12-01T08:00:00Z',
        overlay: moved('older-block', '2027-01-02') });

    it('is returned when the unread plan would have taken precedence', async () => {
        const { service } = await serviceFor([older(), upcoming({ overlay: 'invalid' })]);
        expect(await governing(service, '2027-01-02')).toBe('INVALID');
    });

    it('does not matter when the unread plan would have lost', async () => {
        const { service } = await serviceFor([upcoming(), older()].map(item =>
            item.plan.planId === 'older-block' ? { ...item, overlay: 'invalid' as const } : item));
        expect(await governing(service, '2027-01-02')).toBe('next-block');
    });
});
