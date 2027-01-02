import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activePlan, MONDAY, SATURDAY } from './athleteMove.testSupport';

const mocks = vi.hoisted(() => ({ activeOn: vi.fn(), range: vi.fn(), executions: vi.fn(), header: vi.fn(),
    activations: vi.fn() }));
vi.mock('../services/activeExternalPlanService', async importOriginal => ({
    ...await importOriginal<typeof import('../services/activeExternalPlanService')>(),
    activeExternalPlanService: { getActivePlanState: mocks.activeOn, getActivePlanStatesInRange: mocks.range },
}));
vi.mock('../services/externalPlanService', () => ({ externalPlanService: {
    listPlanIds: vi.fn(async () => ({ status: 'AVAILABLE', data: ['synthetic-block'] })),
    getHeaderState: mocks.header,
    getActivationState: mocks.activations,
    getPlacementMeta: vi.fn(async () => null),
} }));
vi.mock('../services/fixedActivityService', () => ({ fixedActivityService: {
    getActivitiesInRangeState: vi.fn(async () => ({ status: 'AVAILABLE', data: [] })) } }));
vi.mock('./shiftEvidence', async importOriginal => ({
    ...await importOriginal<typeof import('./shiftEvidence')>(), readExecutions: mocks.executions,
}));

import { decideShift, readShiftState, readUpcomingPlan } from './shiftState';

const SUNDAY = '2027-01-03';
const source = activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'wednesday' }],
    { assignments: [{ sessionId: 'a', date: SATURDAY, status: 'moved', movedFrom: MONDAY }] });
const available = { status: 'AVAILABLE', data: source };

beforeEach(() => {
    vi.clearAllMocks();
    mocks.header.mockResolvedValue({ status: 'AVAILABLE', data: source.header });
    mocks.activeOn.mockImplementation(async (_user: string, date: string) => date === SUNDAY ? { status: 'MISSING' } : available);
    mocks.range.mockResolvedValue([available]);
    mocks.executions.mockResolvedValue([]);
    mocks.activations.mockResolvedValue({ status: 'AVAILABLE', data: [{ revision: 1, effectiveFrom: '2027-01-04' }] });
});

describe('shift state for a session moved ahead of the plan start', () => {
    it('still counts it as missed the next day, and moves it again', async () => {
        const read = await readShiftState('athlete-a', SUNDAY, { askAboutActivities: false });
        if (read.kind !== 'ready') throw new Error('expected a plan');
        expect(mocks.executions).toHaveBeenCalledWith('athlete-a', SATURDAY, SUNDAY);
        expect(read.state.input.effectiveFrom).toBe(MONDAY);
        expect([...read.state.input.movedAhead ?? []]).toEqual(['a']);
        expect(read.state.input.nextEffectiveFrom).toBeNull();
        const result = decideShift(read.state, ['sunday', 'monday', 'wednesday']);
        expect(result.kind === 'shift' && result.assignments.find(item => item.sessionId === 'a')?.date).toBe(SUNDAY);
    });

    it('does not report the same revision as both current and upcoming', async () => {
        expect(await readUpcomingPlan('athlete-a', SATURDAY)).toEqual({ status: 'MISSING' });
    });
});

/** Revision 2 of the same plan, as the resolver returns it. */
function secondRevision(startDate: string, effectiveFrom: string, assignment: { date: string }) {
    const base = activePlan([{ id: 'a', day: 'monday', week: 2 }, { id: 'b', day: 'wednesday', week: 2 }],
        { assignments: [{ sessionId: 'a', date: assignment.date, status: 'planned' }] });
    return { ...base, plan: { ...base.plan, revision: 2, startDate },
        header: { ...base.header, revision: 2, startDate, supersededFrom: effectiveFrom },
        placed: base.placed.map(item => item.session.id === 'a' ? { ...item, date: assignment.date } : item) };
}

async function readFor(active: ReturnType<typeof secondRevision>, today: string, firstFrom: string) {
    mocks.header.mockResolvedValue({ status: 'AVAILABLE', data: active.header });
    // Dates before this revision's first day that revision 1 covers are still revision 1's.
    mocks.activeOn.mockImplementation(async (_user: string, date: string) => ({ status: 'AVAILABLE',
        data: date >= firstFrom && date < (active.header.supersededFrom ?? '') ? source : active }));
    mocks.activations.mockResolvedValue({ status: 'AVAILABLE', data: [
        { revision: 1, effectiveFrom: firstFrom }, { revision: 2, effectiveFrom: active.header.supersededFrom }] });
    const read = await readShiftState('athlete-a', today, { askAboutActivities: false });
    if (read.kind !== 'ready') throw new Error(read.kind);
    return read.state;
}

describe('shift state after a republish', () => {
    it('still counts a session moved ahead of the start, and may move it past Monday', async () => {
        const state = await readFor(secondRevision('2026-12-28', MONDAY, { date: SATURDAY }), SUNDAY, MONDAY);
        expect([...state.input.movedAhead ?? []]).toEqual(['a']);
        // The older revision's later effective date is not a takeover.
        expect(state.input.nextEffectiveFrom).toBeNull();
        const result = decideShift(state, ['sunday', 'monday', 'wednesday']);
        expect(result.kind === 'shift' && result.assignments.find(item => item.sessionId === 'a')?.date).toBe(SUNDAY);
    });

    it('does not turn a date an earlier revision governed into a miss', async () => {
        // Mid-plan republish on Wednesday 13: Tuesday 12 belongs to revision 1.
        const state = await readFor(secondRevision(MONDAY, '2027-01-13', { date: '2027-01-12' }), '2027-01-14', MONDAY);
        expect([...state.input.movedAhead ?? []]).toEqual([]);
        const result = decideShift(state, ['thursday', 'friday']);
        expect(result.kind === 'shift' && result.assignments.some(item => item.sessionId === 'a' && item.status === 'moved')).toBeFalsy();
    });
});
