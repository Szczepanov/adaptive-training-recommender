import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirestoreMock, fakeTimestamp, snapshot } from './testFirestore';

const fake = await vi.hoisted(async () => (await import('./testFirestore')).createFirestoreMock()) as ReturnType<typeof createFirestoreMock>;
const release = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => fake.module);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));
vi.mock('../services/firestoreReadRetention', () => ({ releaseRetainedReads: release }));

import { coachingSettingsService, effectiveCoachingSettings } from './coachingSettingsService';
import { ALL_TRAINING_DAYS } from './models';

const stored = { userId: 'athlete', autoShiftEnabled: true, trainingDays: ['monday'], createdAt: fakeTimestamp(1), updatedAt: fakeTimestamp(2) };
const context = { coachUid: 'coach', area: 'schedule' as const, summary: 'Changed training days', changeId: 'change-1' };
const ref = { path: 'users/athlete/coaching_settings/profile' };

beforeEach(() => vi.clearAllMocks());

describe('getState', () => {
    it('distinguishes available, missing, invalid and unavailable', async () => {
        fake.module.getDoc.mockResolvedValue(snapshot(stored));
        expect(await coachingSettingsService.getState('athlete')).toMatchObject({ status: 'AVAILABLE', data: stored });
        fake.module.getDoc.mockResolvedValue(snapshot(undefined));
        expect(await coachingSettingsService.getState('athlete')).toEqual({ status: 'MISSING' });
        fake.module.getDoc.mockResolvedValue(snapshot({}));
        expect(await coachingSettingsService.getState('athlete')).toMatchObject({ status: 'INVALID' });
        fake.module.getDoc.mockRejectedValue(new Error('x'));
        expect(await coachingSettingsService.getState('athlete')).toMatchObject({ status: 'UNAVAILABLE' });
    });
});

describe('effectiveCoachingSettings', () => {
    it('defaults a missing document to shift off on every day', () => {
        expect(effectiveCoachingSettings({ status: 'MISSING' })).toEqual({ autoShiftEnabled: false, trainingDays: [...ALL_TRAINING_DAYS] });
    });

    it('passes stored values through', () => {
        expect(effectiveCoachingSettings({ status: 'AVAILABLE', data: stored as never, revision: null }))
            .toEqual({ autoShiftEnabled: true, trainingDays: ['monday'] });
    });

    it('keeps shift off when the document cannot be trusted', () => {
        expect(effectiveCoachingSettings({ status: 'INVALID', issues: [] }).autoShiftEnabled).toBe(false);
        expect(effectiveCoachingSettings({ status: 'UNAVAILABLE', operation: 'read', retryable: true }).autoShiftEnabled).toBe(false);
    });
});

describe('save', () => {
    const input = { autoShiftEnabled: false, trainingDays: ['friday' as const] };

    it('creates with server timestamps and stages nothing else for the athlete', async () => {
        fake.transaction.get.mockResolvedValue(snapshot(undefined));
        await coachingSettingsService.save('athlete', input);

        expect(fake.transaction.set.mock.calls).toEqual([[ref, { userId: 'athlete', ...input, createdAt: 'SERVER_TS', updatedAt: 'SERVER_TS' }]]);
        expect(fake.transaction.update).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
    });

    it('keeps createdAt and stages the coach change after reading', async () => {
        fake.transaction.get.mockResolvedValue(snapshot(stored));
        await coachingSettingsService.save('athlete', input, context);

        expect(fake.transaction.set.mock.calls[0]).toEqual([ref, expect.objectContaining({ createdAt: stored.createdAt, updatedAt: 'SERVER_TS' })]);
        expect(fake.transaction.set.mock.calls[1][0]).toEqual({ path: 'users/athlete/coach_changes/change-1' });
        expect(fake.transaction.update).toHaveBeenCalledWith({ path: 'users/athlete/coach_grants/coach' }, { lastChangeId: 'change-1' });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it.each([[[]], [['monday', 'monday']], [['funday']]])('rejects training days %j', async trainingDays => {
        await expect(coachingSettingsService.save('athlete', { autoShiftEnabled: true, trainingDays: trainingDays as never })).rejects.toThrow();
        expect(fake.module.runTransaction).not.toHaveBeenCalled();
    });
});
