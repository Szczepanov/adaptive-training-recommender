/** The coach's athlete list: one row per accepted athlete, then the invites still waiting. */
import { getGrantState } from './grantService';
import { listInvitesForCoach } from './inviteService';
import type { CoachInviteWithCode } from './models';

export interface RosterAthleteSummary {
    today: string[];
    next: { title: string; date: string } | null;
    lastTrained: string | null;
    missedCount: number;
    paused: boolean;
}

export type LoadAthleteSummary = (athleteId: string, today: string) => Promise<RosterAthleteSummary>;

export interface RosterAthleteRow {
    kind: 'athlete';
    athleteId: string;
    name: string;
    access: 'active' | 'ended' | 'unavailable';
    today?: string[];
    next?: { title: string; date: string };
    lastTrained?: string;
    missedCount?: number;
    paused?: boolean;
    error?: string;
}

export interface RosterInviteRow {
    kind: 'invite';
    code: string;
    expiresAt: CoachInviteWithCode['expiresAt'];
    expired: boolean;
}

export type RosterRow = RosterAthleteRow | RosterInviteRow;

const ACCESS_ERROR = 'Could not check access. Try again.';
const SUMMARY_ERROR = 'Could not load their training. Try again.';
const UNNAMED_ATHLETE = 'Athlete';

const loadPlanShiftSummary: LoadAthleteSummary = async (athleteId, today) => {
    const { loadAthleteSummary } = await import('../planShift/athleteSummary');
    return loadAthleteSummary(athleteId, today);
};

/** Newest accepted invite per athlete: it carries the name they chose last. */
function acceptedAthletes(invites: readonly CoachInviteWithCode[]): Array<{ athleteId: string; name: string }> {
    const newestFirst = invites
        .filter(invite => invite.status === 'accepted')
        .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
    const byAthlete = new Map<string, string>();
    for (const invite of newestFirst) {
        if (invite.acceptedBy && !byAthlete.has(invite.acceptedBy)) {
            byAthlete.set(invite.acceptedBy, invite.athleteName ?? UNNAMED_ATHLETE);
        }
    }
    return [...byAthlete]
        .map(([athleteId, name]) => ({ athleteId, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function athleteRow(
    coachUid: string,
    athlete: { athleteId: string; name: string },
    today: string,
    loadSummary: LoadAthleteSummary,
): Promise<RosterAthleteRow> {
    const row = { kind: 'athlete' as const, ...athlete };
    // The grant is read first: without an active one, no athlete data is requested.
    const grant = await getGrantState(athlete.athleteId, coachUid);
    if (grant.status === 'MISSING' || (grant.status === 'AVAILABLE' && grant.data.status !== 'active')) {
        return { ...row, access: 'ended' };
    }
    if (grant.status !== 'AVAILABLE') return { ...row, access: 'unavailable', error: ACCESS_ERROR };
    try {
        const { next, lastTrained, ...summary } = await loadSummary(athlete.athleteId, today);
        return {
            ...row,
            access: 'active',
            ...summary,
            ...(next ? { next } : {}),
            ...(lastTrained ? { lastTrained } : {}),
        };
    } catch {
        return { ...row, access: 'active', error: SUMMARY_ERROR };
    }
}

export async function buildRoster(
    coachUid: string,
    today: string,
    loadSummary: LoadAthleteSummary = loadPlanShiftSummary,
): Promise<RosterRow[]> {
    const invites = await listInvitesForCoach(coachUid);
    if (invites.status !== 'AVAILABLE') throw new Error('Could not load your athletes. Try again.');

    const athletes = await Promise.all(
        acceptedAthletes(invites.data).map(athlete => athleteRow(coachUid, athlete, today, loadSummary)),
    );
    const now = Date.now();
    const waiting: RosterInviteRow[] = invites.data
        .filter(invite => invite.status === 'open')
        .map(invite => ({
            kind: 'invite',
            code: invite.code,
            expiresAt: invite.expiresAt,
            expired: now >= invite.expiresAt.toMillis(),
        }));
    return [...athletes, ...waiting];
}
