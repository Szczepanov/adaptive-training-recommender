import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirestoreMock, fakeTimestamp, querySnapshot, snapshot } from './testFirestore';

const fake = await vi.hoisted(async () => (await import('./testFirestore')).createFirestoreMock()) as ReturnType<typeof createFirestoreMock>;
vi.mock('firebase/firestore', () => fake.module);
vi.mock('../firebase', () => ({ getDb: () => ({}) }));

import { INVITE_LIFETIME_MS } from './models';
import {
    InviteError, acceptInvite, cancelInvite, createInvite, inviteStatus, inviteUrl, listInvitesForCoach, readInvite, readInviteCode, withoutInvite,
} from './inviteService';

const CODE = 'a'.repeat(32);
const NOW = Date.parse('2027-01-01T10:00:00.000Z');
const open = {
    coachUid: 'coach', coachName: 'Coach Example', status: 'open' as const, createdAt: fakeTimestamp(NOW),
    expiresAt: fakeTimestamp(NOW + 3_600_000), acceptedBy: null, athleteName: null,
};
const revokedGrant = {
    userId: 'athlete', coachUid: 'coach', coachName: 'Coach Example', status: 'revoked', consentVersion: 1,
    inviteCode: 'b'.repeat(32), grantedAt: fakeTimestamp(1), revokedAt: fakeTimestamp(2), lastChangeId: 'change-7',
};

function documents(byPath: Record<string, unknown>) {
    fake.module.getDoc.mockImplementation(async (ref: { path: string }) => snapshot(byPath[ref.path]));
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

describe('createInvite', () => {
    it('writes a random 32-hex code with an expiry inside the rules limit', async () => {
        const first = await createInvite('coach', '  Coach Example  ');
        const second = await createInvite('coach', 'Coach Example');

        expect(first.code).toMatch(/^[0-9a-f]{32}$/);
        expect(second.code).not.toBe(first.code);
        expect(first.expiresAt.toMillis()).toBe(NOW + INVITE_LIFETIME_MS - 10 * 60 * 1000);
        expect(fake.module.setDoc).toHaveBeenNthCalledWith(1, { path: `coach_invites/${first.code}` }, {
            coachUid: 'coach', coachName: 'Coach Example', status: 'open', createdAt: 'SERVER_TS',
            expiresAt: expect.anything(), acceptedBy: null, athleteName: null,
        });
    });

    it('rejects a blank name', async () => {
        await expect(createInvite('coach', '  ')).rejects.toThrow();
        expect(fake.module.setDoc).not.toHaveBeenCalled();
    });
});

describe('cancelInvite', () => {
    it('only changes the status', async () => {
        await cancelInvite(CODE);
        expect(fake.module.updateDoc).toHaveBeenCalledWith({ path: `coach_invites/${CODE}` }, { status: 'cancelled' });
    });
});

describe('readInvite', () => {
    it('distinguishes available, missing, invalid and unavailable', async () => {
        documents({ [`coach_invites/${CODE}`]: open });
        expect(await readInvite(CODE)).toMatchObject({ status: 'AVAILABLE', data: { code: CODE } });
        documents({});
        expect(await readInvite(CODE)).toEqual({ status: 'MISSING' });
        documents({ [`coach_invites/${CODE}`]: { coachUid: 'coach' } });
        expect(await readInvite(CODE)).toMatchObject({ status: 'INVALID' });
        fake.module.getDoc.mockRejectedValue(Object.assign(new Error('no'), { code: 'unavailable' }));
        expect(await readInvite(CODE)).toMatchObject({ status: 'UNAVAILABLE', retryable: true });
    });

    it('does not read a malformed code', async () => {
        expect(await readInvite('../x')).toEqual({ status: 'MISSING' });
        expect(fake.module.getDoc).not.toHaveBeenCalled();
    });
});

describe('inviteStatus', () => {
    const invite = { ...open, code: CODE } as never;
    it.each([
        ['open', {}, NOW, 'athlete'],
        ['own', {}, NOW, 'coach'],
        ['used', { status: 'accepted' }, NOW, 'athlete'],
        ['cancelled', { status: 'cancelled' }, NOW, 'athlete'],
        ['expired', {}, NOW + 3_600_000, 'athlete'],
    ] as const)('reports %s', (expected, patch, now, user) => {
        expect(inviteStatus({ ...(invite as object), ...patch } as never, now, user)).toBe(expected);
    });
});

describe('acceptInvite', () => {
    it('writes the grant and the invite in one batch', async () => {
        documents({ [`coach_invites/${CODE}`]: open });
        await acceptInvite('athlete', CODE, ' Athlete A ');

        expect(fake.batch.set).toHaveBeenCalledWith({ path: 'users/athlete/coach_grants/coach' }, {
            userId: 'athlete', coachUid: 'coach', coachName: 'Coach Example', status: 'active', consentVersion: 1,
            inviteCode: CODE, grantedAt: 'SERVER_TS', revokedAt: null, lastChangeId: null,
        });
        expect(fake.batch.update).toHaveBeenCalledWith({ path: `coach_invites/${CODE}` }, { status: 'accepted', acceptedBy: 'athlete', athleteName: 'Athlete A' });
        expect(fake.batch.commit).toHaveBeenCalledTimes(1);
    });

    it('keeps the stored lastChangeId on re-acceptance', async () => {
        documents({ [`coach_invites/${CODE}`]: open, 'users/athlete/coach_grants/coach': revokedGrant });
        await acceptInvite('athlete', CODE, 'Athlete A');
        expect(fake.batch.set.mock.calls[0][1]).toMatchObject({ status: 'active', lastChangeId: 'change-7' });
    });

    it.each([
        ['missing', undefined, 'athlete'],
        ['expired', { ...open, expiresAt: fakeTimestamp(NOW) }, 'athlete'],
        ['used', { ...open, status: 'accepted' }, 'athlete'],
        ['cancelled', { ...open, status: 'cancelled' }, 'athlete'],
        ['own', open, 'coach'],
    ])('fails with %s and writes nothing', async (code, invite, athleteId) => {
        documents({ [`coach_invites/${CODE}`]: invite });
        await expect(acceptInvite(athleteId, CODE, 'Athlete A')).rejects.toMatchObject({ code });
        expect(fake.batch.commit).not.toHaveBeenCalled();
    });

    it('fails when access is already active', async () => {
        documents({ [`coach_invites/${CODE}`]: open, 'users/athlete/coach_grants/coach': { ...revokedGrant, status: 'active', revokedAt: null } });
        await expect(acceptInvite('athlete', CODE, 'Athlete A')).rejects.toMatchObject({ code: 'already_active' });
    });

    it.each([['permission-denied', 'denied'], ['unavailable', 'unavailable']])('maps a %s commit to %s', async (firestoreCode, code) => {
        documents({ [`coach_invites/${CODE}`]: open });
        fake.batch.commit.mockRejectedValueOnce(Object.assign(new Error('x'), { code: firestoreCode }));
        const error = await acceptInvite('athlete', CODE, 'Athlete A').catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(InviteError);
        expect(error).toMatchObject({ code });
    });
});

describe('listInvitesForCoach', () => {
    it('queries own invites and counts unparseable ones', async () => {
        fake.module.getDocs.mockResolvedValue(querySnapshot({ [CODE]: open, ['c'.repeat(32)]: { nope: true } }));
        const state = await listInvitesForCoach('coach');

        expect(fake.module.where).toHaveBeenCalledWith('coachUid', '==', 'coach');
        expect(state).toMatchObject({ status: 'AVAILABLE', data: [{ code: CODE }] });
        expect(state.status === 'AVAILABLE' && state.issues).toHaveLength(1);
    });

    it('reports a failed read', async () => {
        fake.module.getDocs.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }));
        expect(await listInvitesForCoach('coach')).toMatchObject({ status: 'UNAVAILABLE', retryable: false });
    });
});

describe('invite links', () => {
    it('round-trips the code only', () => {
        const url = new URL(inviteUrl(CODE, 'https://app.example'));
        expect(url.toString()).toBe(`https://app.example/?invite=${CODE}`);
        expect(readInviteCode(url.search)).toBe(CODE);
    });

    it.each(['', '?invite=', '?invite=abc', `?invite=${'A'.repeat(32)}`, `?invite=${CODE}0`])('ignores %j', search => {
        expect(readInviteCode(search)).toBeNull();
    });
});

it('removes only the invite from the address', () => {
    expect(withoutInvite({ pathname: '/', search: `?invite=${'a'.repeat(32)}&screen=plan`, hash: '#x' })).toBe('/?screen=plan#x');
    expect(withoutInvite({ pathname: '/', search: `?invite=${'a'.repeat(32)}`, hash: '' })).toBe('/');
});
