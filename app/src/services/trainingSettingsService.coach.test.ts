import { beforeEach, describe, expect, it, vi } from 'vitest';

const firestore = vi.hoisted(() => {
    const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn() };
    return {
        transaction,
        doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
        getDoc: vi.fn(),
        serverTimestamp: vi.fn(() => 'SERVER_TS'),
        runTransaction: vi.fn(async (_db: unknown, run: (tx: typeof transaction) => unknown) => run(transaction)),
    };
});
const release = vi.hoisted(() => vi.fn());
const constraints = vi.hoisted(() => ({ listConstraints: vi.fn(async () => []) }));
vi.mock('firebase/firestore', () => firestore);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));
vi.mock('./firestoreReadRetention', () => ({ releaseRetainedReads: release }));
vi.mock('./constraintService', () => ({ constraintService: constraints }));

import { AthleteProfileMissingError } from '../coaching/errors';
import { TrainingSettingsService, createDefaultTrainingSettings } from './trainingSettingsService';

const NOW = '2027-01-01T10:00:00.000Z';
const stored = createDefaultTrainingSettings('athlete', '2026-12-01T00:00:00.000Z');
const context = { coachUid: 'coach', area: 'setup' as const, summary: 'Setup change', changeId: 'change-1' };
const ref = { path: 'users/athlete/trainingSettings/profile' };
const service = new TrainingSettingsService();
const snap = (data: unknown) => ({ exists: () => data !== undefined, data: () => data });

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: Date.parse(NOW) });
    firestore.transaction.get.mockResolvedValue(snap(stored));
});

describe('resetUnreadableSettings', () => {
    it('replaces only the sections that cannot be read', async () => {
        const injuries = [{ id: 'i1', severity: 'monitor', region: 'knee', createdAt: '2026-12-01' }];
        firestore.transaction.get.mockResolvedValue(snap({ ...stored, equipment: 'junk', injuries, recoveryBootstrapDate: '2026-12-10' }));
        await service.resetUnreadableSettings('athlete');
        expect(release).toHaveBeenCalled();
        expect(firestore.transaction.set).toHaveBeenCalledTimes(1);
        expect(firestore.transaction.set.mock.calls[0][1]).toMatchObject({
            createdAt: stored.createdAt, equipment: stored.equipment, injuries, recoveryBootstrapDate: '2026-12-10',
        });
    });

    it('keeps the valid injuries when one cannot be read', async () => {
        const valid = { id: 'i1', severity: 'limit', region: 'knee', createdAt: '2026-12-01' };
        firestore.transaction.get.mockResolvedValue(snap({ ...stored, injuries: [valid, { severity: 'junk' }] }));
        await service.resetUnreadableSettings('athlete');
        expect(firestore.transaction.set.mock.calls[0][1].injuries).toEqual([valid]);
    });

    it('leaves readable or missing settings alone', async () => {
        await service.resetUnreadableSettings('athlete');
        firestore.transaction.get.mockResolvedValue(snap(undefined));
        await service.resetUnreadableSettings('athlete');
        expect(firestore.transaction.set).not.toHaveBeenCalled();
    });
});

describe('updateTrainingSettings', () => {
    it('without a context writes the whole document and no coach document', async () => {
        const updated = await service.updateTrainingSettings('athlete', { equipment: { free_weights: true } });

        expect(firestore.transaction.set.mock.calls).toEqual([[ref, {
            ...stored, equipment: { ...stored.equipment, free_weights: true }, updatedAt: NOW,
        }]]);
        expect(updated.equipment.free_weights).toBe(true);
        expect(firestore.transaction.update).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });

    it('with a context updates only the setup fields and stages the change', async () => {
        await service.updateTrainingSettings('athlete', { equipment: { free_weights: true } }, context);

        const [[target, payload], grantUpdate] = firestore.transaction.update.mock.calls;
        expect(target).toEqual(ref);
        expect(Object.keys(payload).sort()).toEqual(['defaults', 'equipment', 'guardrails', 'injuries', 'schemaVersion', 'updatedAt']);
        expect(grantUpdate).toEqual([{ path: 'users/athlete/coach_grants/coach' }, { lastChangeId: 'change-1' }]);
        expect(firestore.transaction.set.mock.calls).toEqual([[{ path: 'users/athlete/coach_changes/change-1' }, expect.objectContaining({ area: 'setup' })]]);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('with a context refuses a missing profile without creating one', async () => {
        firestore.transaction.get.mockResolvedValue(snap(undefined));

        await expect(service.updateTrainingSettings('athlete', { defaults: { weekdayMaxMinutes: 30 } }, context))
            .rejects.toThrow(AthleteProfileMissingError);
        await expect(service.updateTrainingSettings('athlete', { defaults: { weekdayMaxMinutes: 30 } }, context))
            .rejects.toThrow('Ask them to open the app once.');
        expect(firestore.transaction.set).not.toHaveBeenCalled();
        expect(constraints.listConstraints).not.toHaveBeenCalled();
    });

    it.each([
        [{ preferences: { preferActiveRecovery: true } }],
        [{ migration: { legacyReviewed: false } }],
    ])('with a context rejects %j', async update => {
        await expect(service.updateTrainingSettings('athlete', update, context)).rejects.toThrow();
        expect(firestore.runTransaction).not.toHaveBeenCalled();
    });
});
