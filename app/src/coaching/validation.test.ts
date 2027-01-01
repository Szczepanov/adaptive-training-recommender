import { describe, expect, it } from 'vitest';
import { parseCoachChange, parseCoachGrant, parseCoachInvite, parseCoachingSettings } from './validation';
import { fakeTimestamp } from './testFirestore';

const CODE = 'a'.repeat(32);
const ts = fakeTimestamp(1_000);

const invite = {
    coachUid: 'coach', coachName: 'Coach Example', status: 'open', createdAt: ts, expiresAt: ts,
    acceptedBy: null, athleteName: null,
};
const grant = {
    userId: 'athlete', coachUid: 'coach', coachName: 'Coach Example', status: 'active', consentVersion: 1,
    inviteCode: CODE, grantedAt: ts, revokedAt: null, lastChangeId: null,
};
const change = { userId: 'athlete', coachUid: 'coach', area: 'goals', summary: 'Added a goal', createdAt: ts };
const settings = { userId: 'athlete', autoShiftEnabled: true, trainingDays: ['monday', 'friday'], createdAt: ts, updatedAt: ts };

describe('parseCoachInvite', () => {
    it('returns the invite with its code', () => {
        expect(parseCoachInvite(invite, CODE)).toEqual({ ...invite, code: CODE });
        expect(parseCoachInvite({ ...invite, status: 'accepted', acceptedBy: 'athlete', athleteName: 'Athlete A' }, CODE)).not.toBeNull();
    });

    it.each([
        ['an extra key', { ...invite, extra: 1 }],
        ['a missing key', { coachUid: 'coach' }],
        ['a long name', { ...invite, coachName: 'x'.repeat(81) }],
        ['an empty name', { ...invite, coachName: '' }],
        ['an unknown status', { ...invite, status: 'gone' }],
        ['a string timestamp', { ...invite, expiresAt: '2027-01-08' }],
        ['a pending server timestamp', { ...invite, createdAt: null }],
        ['a bad athlete name', { ...invite, athleteName: '' }],
        ['a non-object', null],
    ])('rejects %s', (_label, raw) => {
        expect(parseCoachInvite(raw, CODE)).toBeNull();
    });

    it('rejects a malformed code', () => {
        expect(parseCoachInvite(invite, 'A'.repeat(32))).toBeNull();
    });
});

describe('parseCoachGrant', () => {
    it('accepts an active and a revoked grant', () => {
        expect(parseCoachGrant(grant, 'athlete', 'coach')).toEqual(grant);
        expect(parseCoachGrant({ ...grant, status: 'revoked', revokedAt: ts, lastChangeId: 'c-1' }, 'athlete', 'coach')).not.toBeNull();
    });

    it.each([
        ['another athlete', { ...grant, userId: 'other' }],
        ['another coach', { ...grant, coachUid: 'other' }],
        ['another consent version', { ...grant, consentVersion: 2 }],
        ['an extra key', { ...grant, extra: true }],
        ['a bad invite code', { ...grant, inviteCode: 'abc' }],
        ['a bad change id', { ...grant, lastChangeId: 'a/b' }],
        ['an active grant with a revocation time', { ...grant, revokedAt: ts }],
        ['a revoked grant without one', { ...grant, status: 'revoked' }],
    ])('rejects %s', (_label, raw) => {
        expect(parseCoachGrant(raw, 'athlete', 'coach')).toBeNull();
    });
});

describe('parseCoachChange', () => {
    it('returns the change with its id', () => {
        expect(parseCoachChange(change, 'athlete', 'c-1')).toEqual({ ...change, id: 'c-1' });
    });

    it.each([
        ['another athlete', { ...change, userId: 'other' }],
        ['an unknown area', { ...change, area: 'logs' }],
        ['a long summary', { ...change, summary: 'x'.repeat(201) }],
        ['an extra key', { ...change, note: 'x' }],
    ])('rejects %s', (_label, raw) => {
        expect(parseCoachChange(raw, 'athlete', 'c-1')).toBeNull();
    });
});

describe('parseCoachingSettings', () => {
    it('returns valid settings', () => {
        expect(parseCoachingSettings(settings, 'athlete')).toEqual(settings);
    });

    it.each([
        ['another athlete', { ...settings, userId: 'other' }],
        ['no training day', { ...settings, trainingDays: [] }],
        ['a duplicate day', { ...settings, trainingDays: ['monday', 'monday'] }],
        ['an unknown day', { ...settings, trainingDays: ['funday'] }],
        ['a non-boolean switch', { ...settings, autoShiftEnabled: 'yes' }],
        ['an extra key', { ...settings, extra: 1 }],
        ['a string timestamp', { ...settings, updatedAt: '2027-01-01' }],
    ])('rejects %s', (_label, raw) => {
        expect(parseCoachingSettings(raw, 'athlete')).toBeNull();
    });
});
