import { describe, expect, it, vi } from 'vitest';
import type { Firestore, Transaction } from 'firebase/firestore';

vi.mock('firebase/firestore', () => ({ doc: (_db: unknown, ...path: string[]) => path.join('/') }));

import { SessionMovedError } from './errors';
import { assertStillPlanned } from './sessionStartGuard';

const PLAN = 'users/u/external_plans/p';

function transactionFor(latestRevision: number): Transaction {
    const documents: Record<string, Record<string, unknown>> = {
        [PLAN]: { revision: latestRevision, startDate: '2027-01-04', weekCount: 2, supersededFrom: '2027-01-04' },
        [`${PLAN}/activations/1`]: { effectiveFrom: '2027-01-04' },
        [`${PLAN}/revisions/1`]: { startDate: '2027-01-04', weekCount: 2 },
    };
    return { get: async (path: string) => ({ exists: () => path in documents, data: () => documents[path] }) } as unknown as Transaction;
}

const start = (latestRevision: number) => assertStillPlanned(transactionFor(latestRevision), {} as Firestore, 'u',
    { source: { kind: 'external_plan', planId: 'p', revision: 1, sessionId: 'a', contentHash: 'h' }, date: '2027-01-02' });

describe('starting a session moved ahead of the plan start', () => {
    it('is allowed from the newest revision', async () => {
        await expect(start(1)).resolves.toBeUndefined();
    });

    it('is refused once a newer revision of the plan exists', async () => {
        await expect(start(2)).rejects.toThrow(SessionMovedError);
    });
});
