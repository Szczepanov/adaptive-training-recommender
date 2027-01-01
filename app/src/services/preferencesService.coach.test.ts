import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserPreferences } from '../engine/models';
import { applyEstimated1RmEdit } from '../components/preferences/estimated1RmEdit';

const firestore = vi.hoisted(() => {
    const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn() };
    return {
        transaction,
        doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
        getDoc: vi.fn(),
        setDoc: vi.fn(async () => undefined),
        deleteField: vi.fn(() => 'DELETE_FIELD'),
        serverTimestamp: vi.fn(() => 'SERVER_TS'),
        runTransaction: vi.fn(async (_db: unknown, run: (tx: typeof transaction) => unknown) => run(transaction)),
    };
});
const release = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => firestore);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));
vi.mock('./firestoreReadRetention', () => ({ releaseRetainedReads: release, getDocRetained: firestore.getDoc }));

import { AthleteProfileMissingError } from '../coaching/errors';
import { PreferencesService } from './preferencesService';

const NOW = '2027-01-01T10:00:00.000Z';
const stored: UserPreferences = {
    userId: 'athlete', preferredRecoveryStyle: 'mixed', defaultWeekdayTimeMin: 45, defaultWeekendTimeMin: 60,
    preferredTimeOfDay: 'flexible', preferredModalities: [], deprioritizedModalities: [], avoidedModalities: [],
    unavailableModalities: [], explanationVerbosity: 'detailed', conservativeBias: false,
    preferredUnits: { distance: 'km', weight: 'kg', temperature: 'celsius' },
    performanceProfile: {
        ftpWatts: 200, estimated1RmKg: { front_squat: 100 },
        estimated1RmSources: { front_squat: { source: 'derived' } },
    },
    schemaVersion: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};
const context = { coachUid: 'coach', area: 'maxes' as const, summary: 'Maxes', changeId: 'change-1' };
const ref = { path: 'users/athlete/preferences/profile' };
const service = new PreferencesService();
const snap = (data: unknown) => ({ exists: () => data !== undefined, data: () => data });

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: Date.parse(NOW) });
    firestore.transaction.get.mockResolvedValue(snap(stored));
    firestore.getDoc.mockResolvedValue(snap(stored));
});

describe('updateAsCoach', () => {
    it('writes only the edited fields and updatedAt', async () => {
        await service.updateAsCoach('athlete', { defaultWeekdayTimeMin: 50 }, context);

        expect(firestore.transaction.update.mock.calls[0]).toEqual([ref, { defaultWeekdayTimeMin: 50, updatedAt: NOW }]);
        expect(firestore.transaction.update.mock.calls[1]).toEqual([{ path: 'users/athlete/coach_grants/coach' }, { lastChangeId: 'change-1' }]);
        expect(firestore.transaction.set.mock.calls).toEqual([[{ path: 'users/athlete/coach_changes/change-1' }, expect.objectContaining({ area: 'maxes' })]]);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('applies the profile edit to the current document, so an athlete edit survives', async () => {
        firestore.transaction.get.mockResolvedValue(snap({ ...stored, performanceProfile: { ...stored.performanceProfile, ftpWatts: 260 } }));

        const result = await service.updateAsCoach('athlete', {
            performanceProfile: current => applyEstimated1RmEdit(current, 'conventional_deadlift', '180', NOW, 'coach'),
        }, context);

        const payload = firestore.transaction.update.mock.calls[0][1];
        expect(Object.keys(payload).sort()).toEqual(['performanceProfile', 'updatedAt']);
        expect(payload.performanceProfile).toMatchObject({
            ftpWatts: 260,
            estimated1RmKg: { front_squat: 100, conventional_deadlift: 180 },
            estimated1RmSources: { conventional_deadlift: { source: 'coach' } },
        });
        expect(result.performanceProfile?.ftpWatts).toBe(260);
    });

    it('removes cleared maxes from the written profile', async () => {
        await service.updateAsCoach('athlete', { clearedEstimated1RmIds: ['front_squat'] }, context);

        expect(firestore.transaction.update.mock.calls[0][1]).toEqual({ performanceProfile: { ftpWatts: 200 }, updatedAt: NOW });
    });

    it('refuses a missing profile', async () => {
        firestore.transaction.get.mockResolvedValue(snap(undefined));
        await expect(service.updateAsCoach('athlete', { defaultWeekdayTimeMin: 50 }, context)).rejects.toThrow(AthleteProfileMissingError);
        expect(firestore.transaction.update).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });

    it('rejects an invalid merged result and an empty edit', async () => {
        await expect(service.updateAsCoach('athlete', { defaultWeekdayTimeMin: 0 }, context)).rejects.toThrow('Validation failed');
        await expect(service.updateAsCoach('athlete', {}, context)).rejects.toThrow();
        expect(firestore.transaction.update).not.toHaveBeenCalled();
    });
});

describe('upsertPreferences without a coach', () => {
    it('keeps the same merge write and stages no coach document', async () => {
        await service.upsertPreferences('athlete', { defaultWeekdayTimeMin: 50 });

        expect(firestore.setDoc.mock.calls).toEqual([[ref, { ...stored, defaultWeekdayTimeMin: 50, shadowModeEnabled: false, updatedAt: NOW }, { merge: true }]]);
        expect(firestore.runTransaction).not.toHaveBeenCalled();
        expect(firestore.transaction.update).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });
});
