import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirestoreMock, fakeTimestamp, querySnapshot, snapshot } from './testFirestore';

const fake = await vi.hoisted(async () => (await import('./testFirestore')).createFirestoreMock()) as ReturnType<typeof createFirestoreMock>;
vi.mock('firebase/firestore', () => fake.module);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));

import { getGrantState, listActiveGrants, listGrants, listRecentChanges, revokeGrant } from './grantService';

const grant = (coachUid: string, status: 'active' | 'revoked') => ({
    userId: 'athlete', coachUid, coachName: 'Coach Example', status, consentVersion: 1, inviteCode: 'a'.repeat(32),
    grantedAt: fakeTimestamp(1), revokedAt: status === 'active' ? null : fakeTimestamp(2), lastChangeId: null,
});

beforeEach(() => vi.clearAllMocks());

describe('getGrantState', () => {
    it('distinguishes available, missing, invalid and unavailable', async () => {
        fake.module.getDoc.mockResolvedValue(snapshot(grant('coach', 'active')));
        expect(await getGrantState('athlete', 'coach')).toMatchObject({ status: 'AVAILABLE', data: { status: 'active' } });
        expect(fake.module.getDoc).toHaveBeenCalledWith({ path: 'users/athlete/coach_grants/coach' });
        fake.module.getDoc.mockResolvedValue(snapshot(undefined));
        expect(await getGrantState('athlete', 'coach')).toEqual({ status: 'MISSING' });
        fake.module.getDoc.mockResolvedValue(snapshot({ status: 'active' }));
        expect(await getGrantState('athlete', 'coach')).toMatchObject({ status: 'INVALID' });
        fake.module.getDoc.mockRejectedValue(new Error('offline'));
        expect(await getGrantState('athlete', 'coach')).toMatchObject({ status: 'UNAVAILABLE' });
    });
});

describe('grant lists', () => {
    it('lists all grants, or only active ones, keeping issues', async () => {
        fake.module.getDocs.mockResolvedValue(querySnapshot({ one: grant('one', 'active'), two: grant('two', 'revoked'), bad: {} }));

        const all = await listGrants('athlete');
        expect(all.status === 'AVAILABLE' && all.data.map(item => item.coachUid)).toEqual(['one', 'two']);
        const active = await listActiveGrants('athlete');
        expect(active.status === 'AVAILABLE' && active.data.map(item => item.coachUid)).toEqual(['one']);
        expect(active.status === 'AVAILABLE' && active.issues).toHaveLength(1);
    });

    it('reports a failed read', async () => {
        fake.module.getDocs.mockRejectedValue(new Error('x'));
        expect(await listActiveGrants('athlete')).toMatchObject({ status: 'UNAVAILABLE' });
    });
});

describe('revokeGrant', () => {
    it('changes only status and revokedAt', async () => {
        await revokeGrant('athlete', 'coach');
        expect(fake.module.updateDoc).toHaveBeenCalledWith({ path: 'users/athlete/coach_grants/coach' }, { status: 'revoked', revokedAt: 'SERVER_TS' });
    });
});

describe('listRecentChanges', () => {
    it('reads the newest changes with a limit', async () => {
        fake.module.getDocs.mockResolvedValue(querySnapshot({
            c1: { userId: 'athlete', coachUid: 'coach', area: 'plan', summary: 'Synthetic', createdAt: fakeTimestamp(1) },
        }));
        const state = await listRecentChanges('athlete');
        expect(fake.module.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
        expect(fake.module.limit).toHaveBeenCalledWith(20);
        expect(state).toMatchObject({ status: 'AVAILABLE', data: [{ id: 'c1', area: 'plan' }] });
    });
});
