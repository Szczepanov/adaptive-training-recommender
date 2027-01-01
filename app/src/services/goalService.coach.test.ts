import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserGoal } from '../engine/models';

const firestore = vi.hoisted(() => {
    const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn() };
    return {
        transaction,
        addDoc: vi.fn(async () => ({ id: 'goal-1', path: 'users/athlete/goals/goal-1' })),
        collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
        doc: vi.fn((first: { path?: string }, ...segments: string[]) => (segments.length === 0
            ? { id: 'goal-new', path: `${first.path}/goal-new` }
            : { id: segments[segments.length - 1], path: segments.join('/') })),
        deleteDoc: vi.fn(),
        deleteField: vi.fn(() => 'DELETE_FIELD'),
        getDoc: vi.fn(),
        getDocs: vi.fn(),
        query: vi.fn(),
        where: vi.fn(),
        setDoc: vi.fn(async () => undefined),
        serverTimestamp: vi.fn(() => 'SERVER_TS'),
        runTransaction: vi.fn(async (_db: unknown, run: (tx: typeof transaction) => unknown) => run(transaction)),
    };
});
const release = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => firestore);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));
vi.mock('./firestoreReadRetention', () => ({ releaseRetainedReads: release, getDocsRetained: vi.fn() }));

import { GoalService } from './goalService';

const NOW = '2027-01-01T10:00:00.000Z';
const input = { category: 'mid-term' as const, domain: 'strength' as const, title: 'Synthetic goal', priority: 3, status: 'active' as const };
const stored: UserGoal & { id: string } = { ...input, id: 'goal-1', userId: 'athlete', schemaVersion: 1, createdAt: NOW, updatedAt: NOW };
const context = { coachUid: 'coach', area: 'goals' as const, summary: 'Goal change', changeId: 'change-1' };
const service = new GoalService();

const coachWrites = () => [
    [{ id: 'change-1', path: 'users/athlete/coach_changes/change-1' }, expect.objectContaining({ area: 'goals', coachUid: 'coach' })],
];
const snap = (data: unknown) => ({ exists: () => data !== undefined, data: () => data, id: 'goal-1' });

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: Date.parse(NOW) });
    firestore.getDoc.mockResolvedValue(snap(stored));
    firestore.transaction.get.mockResolvedValue(snap(stored));
});

describe('without a coach context nothing changes', () => {
    it('createGoal keeps addDoc then merge set', async () => {
        const goal = await service.createGoal('athlete', input);
        const base = {
            userId: 'athlete', category: 'mid-term', domain: 'strength', title: 'Synthetic goal', priority: 3,
            status: 'active', schemaVersion: 1, createdAt: NOW, updatedAt: NOW,
        };
        expect(firestore.addDoc.mock.calls).toEqual([[{ path: 'users/athlete/goals' }, expect.objectContaining(base)]]);
        expect(firestore.setDoc.mock.calls).toEqual([[{ id: 'goal-1', path: 'users/athlete/goals/goal-1' }, { ...goalPayload(goal) }, { merge: true }]]);
        expect(firestore.runTransaction).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });

    it('updateGoal keeps a single merge set', async () => {
        const updated = await service.updateGoal('athlete', 'goal-1', { title: 'Renamed' });
        expect(firestore.setDoc.mock.calls).toEqual([[{ id: 'goal-1', path: 'users/athlete/goals/goal-1' }, expect.objectContaining({ title: 'Renamed' }), { merge: true }]]);
        expect(updated.title).toBe('Renamed');
        expect(firestore.runTransaction).not.toHaveBeenCalled();
        expect(firestore.transaction.set).not.toHaveBeenCalled();
    });
});

function goalPayload(goal: UserGoal) {
    return Object.fromEntries(Object.entries(goal).filter(([key, value]) => value !== undefined && !(key === 'category' && goal.targetDate)));
}

describe('with a coach context', () => {
    it('createGoal writes the goal and the change in one transaction', async () => {
        const goal = await service.createGoal('athlete', input, context);

        expect(goal).toMatchObject({ id: 'goal-new', userId: 'athlete' });
        expect(firestore.addDoc).not.toHaveBeenCalled();
        expect(firestore.setDoc).not.toHaveBeenCalled();
        expect(firestore.transaction.set.mock.calls).toEqual([
            [{ id: 'goal-new', path: 'users/athlete/goals/goal-new' }, expect.objectContaining({ id: 'goal-new', title: 'Synthetic goal' })],
            ...coachWrites(),
        ]);
        expect(firestore.transaction.update).toHaveBeenCalledWith({ id: 'coach', path: 'users/athlete/coach_grants/coach' }, { lastChangeId: 'change-1' });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('updateGoal re-reads inside the transaction before staging', async () => {
        firestore.transaction.get.mockResolvedValue(snap({ ...stored, priority: 5 }));
        const updated = await service.updateGoal('athlete', 'goal-1', { title: 'Renamed' }, context);

        expect(updated).toMatchObject({ title: 'Renamed', priority: 5 });
        expect(firestore.getDoc).not.toHaveBeenCalled();
        expect(firestore.transaction.set.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ title: 'Renamed' }), { merge: true }]);
        expect(firestore.transaction.get.mock.invocationCallOrder[0]).toBeLessThan(firestore.transaction.set.mock.invocationCallOrder[0]);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('archiveGoal passes the context through', async () => {
        await expect(service.archiveGoal('athlete', 'goal-1', context)).resolves.toMatchObject({ status: 'archived' });
        expect(firestore.transaction.update).toHaveBeenCalledTimes(1);
    });

    it('stages nothing for a missing goal', async () => {
        firestore.transaction.get.mockResolvedValue(snap(undefined));
        await expect(service.updateGoal('athlete', 'goal-1', { title: 'x' }, context)).rejects.toThrow('Goal not found');
        expect(firestore.transaction.set).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });

    it('stages nothing for an invalid goal', async () => {
        await expect(service.createGoal('athlete', { ...input, priority: 99 }, context)).rejects.toThrow('Validation failed');
        expect(firestore.transaction.set).not.toHaveBeenCalled();
    });
});
