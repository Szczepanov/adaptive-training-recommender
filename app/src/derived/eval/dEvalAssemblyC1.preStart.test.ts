import { describe, expect, it } from 'vitest';
import type { PlacementEvent } from '../../ledger/placementHistory';
import { indexPlans } from './dEvalAssemblyC1';
import type { DEvalRawLedgerData } from './dEvalRawLedger';

const event = (changedOn: string, status: 'planned' | 'dropped'): PlacementEvent => ({
    userId: 'u', planId: 'next', revision: 1, changedOn, recordedAt: `${changedOn}T08:00:00.000Z`, previous: [],
    assignments: [{ sessionId: 's', date: '2027-01-02', status }], successors: {},
});

describe('D-EVAL governance ahead of a plan start', () => {
    it('is decided by the placement as it stood on that date, not at the cutoff', () => {
        const raw = { planRevisions: [{ planId: 'next', revision: 1, contentHash: 'h', importedAt: '2027-01-01T08:00:00.000Z',
            horizon: { effectiveFrom: '2027-01-04', startDate: '2027-01-04', endDate: '2027-01-17' }, sessions: [] }],
        placements: [], placementHistory: [event('2027-01-02', 'planned'), event('2027-01-05', 'dropped')] } as unknown as DEvalRawLedgerData;
        expect(indexPlans(raw, '2027-01-10').governingOn('2027-01-02')?.planId).toBe('next');
    });
});
