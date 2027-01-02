import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activePlan, MONDAY } from './athleteMove.testSupport';

const mocks = vi.hoisted(() => ({ assert: vi.fn() }));
vi.mock('../firebase', () => ({ getDb: vi.fn(), db: {}, auth: {} }));
vi.mock('./sessionStartGuard', () => ({ assertNotStarted: mocks.assert }));
vi.mock('../services/sessionOccurrenceService', () => ({
    deterministicExternalPlanOccurrenceId: vi.fn(async (date: string, ref: { sessionId: string }) => `${date}-${ref.sessionId}`),
    sessionOccurrenceService: { getOccurrencesInRangeState: vi.fn(async () => ({ status: 'AVAILABLE', data: [] })) },
}));

import { movedSessionGuard } from './planShiftService';
import type { ExternalPlacementAssignment } from '../engine/models';

const source = activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'monday' }, { id: 'c', day: 'wednesday' }]);
const on = (sessionId: string, date: string, dayOrder?: number): ExternalPlacementAssignment =>
    ({ sessionId, date, status: 'moved', movedFrom: MONDAY, ...(dayOrder ? { dayOrder } : {}) });

async function guarded(next: ExternalPlacementAssignment[]): Promise<string[]> {
    const verify = await movedSessionGuard('u', source, MONDAY, next);
    await verify({} as never);
    const slots = mocks.assert.mock.calls[0][3] as { sessionId: string }[];
    return [...new Set(slots.map(slot => slot.sessionId))].sort();
}

beforeEach(() => vi.clearAllMocks());

describe('movedSessionGuard and the order of today', () => {
    it('checks the sessions a reorder moves', async () => {
        expect(await guarded([on('a', MONDAY, 2), on('b', MONDAY, 1)])).toEqual(['a', 'b']);
    });

    it('checks the sessions something is placed ahead of', async () => {
        expect(await guarded([on('c', MONDAY, 1), on('a', MONDAY, 2), on('b', MONDAY, 3)])).toEqual(['a', 'b']);
    });

    it('leaves the others alone when one leaves the day or joins at the end', async () => {
        expect(await guarded([on('a', '2027-01-07')])).toEqual(['a']);
        vi.clearAllMocks();
        expect(await guarded([on('c', MONDAY), on('a', MONDAY), on('b', MONDAY)])).toEqual([]);
    });
});
