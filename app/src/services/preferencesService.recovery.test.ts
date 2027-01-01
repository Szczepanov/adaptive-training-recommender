import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserPreferences } from '../engine/models';

const transaction = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('firebase/firestore', async original => ({
    ...await original<typeof import('firebase/firestore')>(),
    doc: (_db: unknown, ...path: string[]) => path.join('/'),
    runTransaction: async (_db: unknown, run: (tx: typeof transaction) => unknown) => run(transaction),
}));
vi.mock('../firebase', () => ({ getDb: () => ({}) }));

import { isReadableProfile, preferencesService } from './preferencesService';

const withProfile = (performanceProfile: unknown) => ({ userId: 'u1', performanceProfile }) as unknown as UserPreferences;

beforeEach(() => vi.clearAllMocks());

describe('isReadableProfile', () => {
    it('accepts a normal, partial or missing profile, whatever else the document lacks', () => {
        for (const profile of [undefined, {}, { weightKg: null, weightMeasuredAt: null }, { ftpWatts: 250, weightKg: 80, strength: { estimated1RmKg: { squat: 100 } } }]) {
            expect(isReadableProfile(withProfile(profile))).toBe(true);
        }
    });

    it('rejects values that would break the form or every later save', () => {
        for (const profile of [null, 'junk', { weightMeasuredAt: 5 }, { weightKg: {} }, { targetSources: { bogus: 'x' } }, { strength: { estimated1RmKg: { squat: 'x' } } }]) {
            expect(isReadableProfile(withProfile(profile))).toBe(false);
        }
    });
});

describe('resetUnreadableProfile', () => {
    const reset = async (profile: unknown) => {
        transaction.get.mockResolvedValue({ data: () => withProfile(profile) });
        await preferencesService.resetUnreadableProfile('u1');
    };

    it('removes only what cannot be read', async () => {
        await reset({ ftpWatts: 250, weightMeasuredAt: 5, targetSources: { bogus: 'x' } });
        expect(transaction.update.mock.calls).toEqual([['users/u1/preferences/profile', { performanceProfile: { ftpWatts: 250 }, updatedAt: expect.any(String) }]]);
    });

    it('survives a profile that is not an object, and leaves a readable one alone', async () => {
        await reset('junk');
        expect(transaction.update.mock.calls[0][1].performanceProfile).toEqual({});
        transaction.update.mockClear();
        await reset({ ftpWatts: 250 });
        expect(transaction.update).not.toHaveBeenCalled();
    });
});
