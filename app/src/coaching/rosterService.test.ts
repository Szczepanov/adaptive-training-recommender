import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeTimestamp } from './testFirestore';

const invites = vi.hoisted(() => ({ listInvitesForCoach: vi.fn() }));
const grants = vi.hoisted(() => ({ getGrantState: vi.fn() }));
const summary = vi.hoisted(() => ({ loadAthleteSummary: vi.fn() }));
vi.mock('./inviteService', () => invites);
vi.mock('./grantService', () => grants);
vi.mock('../planShift/athleteSummary', () => summary);

import { buildRoster } from './rosterService';

const NOW = Date.parse('2027-01-01T10:00:00.000Z');
const TODAY = '2027-01-01';
const invite = (code: string, extra: Record<string, unknown>) => ({
    code, coachUid: 'coach', coachName: 'Coach Example', status: 'accepted', createdAt: fakeTimestamp(1),
    expiresAt: fakeTimestamp(NOW + 1000), acceptedBy: null, athleteName: null, ...extra,
});
const list = (data: unknown[]) => ({ status: 'AVAILABLE', data, revision: null });
const active = { status: 'AVAILABLE', data: { status: 'active' }, revision: null };
const full = { today: ['Squat'], next: { title: 'Full body', date: '2027-01-05' }, lastTrained: '2026-12-30', missedCount: 1, paused: false };

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
    grants.getGrantState.mockResolvedValue(active);
});
afterEach(() => vi.useRealTimers());

describe('buildRoster', () => {
    it('gives one row per athlete with the newest name, then open invites', async () => {
        invites.listInvitesForCoach.mockResolvedValue(list([
            invite('1', { acceptedBy: 'a', athleteName: 'Old name' }),
            invite('2', { acceptedBy: 'a', athleteName: 'Athlete A', createdAt: fakeTimestamp(5) }),
            invite('3', { status: 'open' }),
            invite('4', { status: 'open', expiresAt: fakeTimestamp(NOW - 1) }),
            invite('5', { status: 'cancelled' }),
        ]));
        const load = vi.fn().mockResolvedValue(full);

        const rows = await buildRoster('coach', TODAY, load);

        expect(rows).toEqual([
            { kind: 'athlete', athleteId: 'a', name: 'Athlete A', access: 'active', ...full },
            { kind: 'invite', code: '3', expiresAt: expect.anything(), expired: false },
            { kind: 'invite', code: '4', expiresAt: expect.anything(), expired: true },
        ]);
        expect(load).toHaveBeenCalledWith('a', TODAY);
    });

    it('omits absent next and last-trained values', async () => {
        invites.listInvitesForCoach.mockResolvedValue(list([invite('1', { acceptedBy: 'a', athleteName: 'A' })]));
        const rows = await buildRoster('coach', TODAY, async () => ({ today: [], next: null, lastTrained: null, missedCount: 0, paused: true }));
        expect(rows).toEqual([{ kind: 'athlete', athleteId: 'a', name: 'A', access: 'active', today: [], missedCount: 0, paused: true }]);
    });

    it.each([
        ['revoked', { status: 'AVAILABLE', data: { status: 'revoked' }, revision: null }],
        ['missing', { status: 'MISSING' }],
    ])('reads no athlete data for a %s grant', async (_label, state) => {
        invites.listInvitesForCoach.mockResolvedValue(list([invite('1', { acceptedBy: 'a', athleteName: 'A' })]));
        grants.getGrantState.mockResolvedValue(state);
        const load = vi.fn();

        expect(await buildRoster('coach', TODAY, load)).toEqual([{ kind: 'athlete', athleteId: 'a', name: 'A', access: 'ended' }]);
        expect(load).not.toHaveBeenCalled();
    });

    it('keeps one failure on its own row', async () => {
        invites.listInvitesForCoach.mockResolvedValue(list([
            invite('1', { acceptedBy: 'a', athleteName: 'A' }),
            invite('2', { acceptedBy: 'b', athleteName: 'B' }),
            invite('3', { acceptedBy: 'c', athleteName: 'C' }),
        ]));
        grants.getGrantState.mockImplementation(async (athleteId: string) => (
            athleteId === 'b' ? { status: 'UNAVAILABLE', operation: 'read', retryable: true } : active));
        const load = vi.fn(async (athleteId: string) => {
            if (athleteId === 'c') throw new Error('boom');
            return full;
        });

        const rows = await buildRoster('coach', TODAY, load);

        expect(rows[0]).toMatchObject({ athleteId: 'a', access: 'active', today: ['Squat'] });
        expect(rows[1]).toEqual({ kind: 'athlete', athleteId: 'b', name: 'B', access: 'unavailable', error: expect.any(String) });
        expect(rows[2]).toEqual({ kind: 'athlete', athleteId: 'c', name: 'C', access: 'active', error: expect.any(String) });
    });

    it('fails when the invite list cannot be read', async () => {
        invites.listInvitesForCoach.mockResolvedValue({ status: 'UNAVAILABLE', operation: 'read', retryable: true });
        await expect(buildRoster('coach', TODAY, vi.fn())).rejects.toThrow();
    });

    it('uses the plan-shift summary loader by default', async () => {
        invites.listInvitesForCoach.mockResolvedValue(list([invite('1', { acceptedBy: 'a', athleteName: 'A' })]));
        summary.loadAthleteSummary.mockResolvedValue(full);
        await buildRoster('coach', TODAY);
        expect(summary.loadAthleteSummary).toHaveBeenCalledWith('a', TODAY);
    });
});
