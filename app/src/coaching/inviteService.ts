/** Single-use coach invites (ADR-0055). A code is 128 random bits and carries no personal data. */
import {
    Timestamp, collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { getDb } from '../firebase';
import type { DataState } from '../engine/dataState';
import { getErrorCode } from '../utils/errors';
import { getGrantState } from './grantService';
import { COACH_CONSENT_VERSION, COACH_NAME_MAX_LENGTH, INVITE_LIFETIME_MS, type CoachInviteWithCode } from './models';
import { documentState, listState, unavailable } from './readStates';
import { INVITE_CODE_PATTERN, parseCoachInvite } from './validation';

/** The rules reject an expiry more than 7 days after server time, and a client clock may run
 *  ahead, so ask for slightly less than the full lifetime. */
const EXPIRY_CLOCK_MARGIN_MS = 10 * 60 * 1000;
const INVITE_CODE_BYTES = 16;
const INVITE_PARAMETER = 'invite';

export type InviteStatus = 'open' | 'expired' | 'used' | 'cancelled' | 'own';
export type InviteErrorCode =
    'missing' | 'expired' | 'used' | 'cancelled' | 'own' | 'already_active' | 'denied' | 'unavailable';

export class InviteError extends Error {
    readonly code: InviteErrorCode;

    constructor(code: InviteErrorCode) {
        super(`Invite could not be accepted: ${code}`);
        this.name = 'InviteError';
        this.code = code;
    }
}

function inviteRef(code: string) {
    return doc(getDb(), 'coach_invites', code);
}

function displayName(name: string): string {
    const trimmed = name.trim().slice(0, COACH_NAME_MAX_LENGTH);
    if (!trimmed) throw new Error('A name is required');
    return trimmed;
}

function newInviteCode(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(INVITE_CODE_BYTES));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createInvite(coachUid: string, coachName: string): Promise<{ code: string; expiresAt: Timestamp }> {
    const name = displayName(coachName);
    const code = newInviteCode();
    const expiresAt = Timestamp.fromMillis(Date.now() + INVITE_LIFETIME_MS - EXPIRY_CLOCK_MARGIN_MS);
    await setDoc(inviteRef(code), {
        coachUid,
        coachName: name,
        status: 'open',
        createdAt: serverTimestamp(),
        expiresAt,
        acceptedBy: null,
        athleteName: null,
    });
    return { code, expiresAt };
}

export async function cancelInvite(code: string): Promise<void> {
    await updateDoc(inviteRef(code), { status: 'cancelled' });
}

export async function readInvite(code: string): Promise<DataState<CoachInviteWithCode>> {
    if (!INVITE_CODE_PATTERN.test(code)) return { status: 'MISSING' };
    try {
        return documentState(await getDoc(inviteRef(code)), 'coach_invites', raw => parseCoachInvite(raw, code));
    } catch (error: unknown) {
        return unavailable('read invite', error);
    }
}

export function inviteStatus(invite: CoachInviteWithCode, nowMs: number, userId: string): InviteStatus {
    if (invite.coachUid === userId) return 'own';
    if (invite.status === 'accepted') return 'used';
    if (invite.status === 'cancelled') return 'cancelled';
    return nowMs >= invite.expiresAt.toMillis() ? 'expired' : 'open';
}

async function openInvite(athleteId: string, code: string): Promise<CoachInviteWithCode> {
    const state = await readInvite(code);
    if (state.status === 'UNAVAILABLE') throw new InviteError(state.retryable ? 'unavailable' : 'denied');
    if (state.status !== 'AVAILABLE') throw new InviteError('missing');
    const status = inviteStatus(state.data, Date.now(), athleteId);
    if (status !== 'open') throw new InviteError(status);
    return state.data;
}

/** The rules require a re-accepted grant to keep its last change id. */
async function previousChangeId(athleteId: string, coachUid: string): Promise<string | null> {
    const state = await getGrantState(athleteId, coachUid);
    if (state.status === 'MISSING') return null;
    if (state.status !== 'AVAILABLE') throw new InviteError('unavailable');
    if (state.data.status === 'active') throw new InviteError('already_active');
    return state.data.lastChangeId;
}

export async function acceptInvite(athleteId: string, code: string, athleteName: string): Promise<void> {
    const name = displayName(athleteName);
    const invite = await openInvite(athleteId, code);
    const lastChangeId = await previousChangeId(athleteId, invite.coachUid);

    const batch = writeBatch(getDb());
    batch.set(doc(getDb(), 'users', athleteId, 'coach_grants', invite.coachUid), {
        userId: athleteId,
        coachUid: invite.coachUid,
        coachName: invite.coachName,
        status: 'active',
        consentVersion: COACH_CONSENT_VERSION,
        inviteCode: code,
        grantedAt: serverTimestamp(),
        revokedAt: null,
        lastChangeId,
    });
    batch.update(inviteRef(code), { status: 'accepted', acceptedBy: athleteId, athleteName: name });
    try {
        await batch.commit();
    } catch (error: unknown) {
        throw new InviteError(getErrorCode(error) === 'permission-denied' ? 'denied' : 'unavailable');
    }
}

export async function listInvitesForCoach(coachUid: string): Promise<DataState<CoachInviteWithCode[]>> {
    try {
        const own = query(collection(getDb(), 'coach_invites'), where('coachUid', '==', coachUid));
        const result = await getDocs(own);
        return listState(result.docs, 'coach_invites', (raw, code) => parseCoachInvite(raw, code));
    } catch (error: unknown) {
        return unavailable('read invites', error);
    }
}

export function inviteUrl(code: string, origin: string): string {
    return `${origin}/?${INVITE_PARAMETER}=${code}`;
}

export function readInviteCode(search: string): string | null {
    const code = new URLSearchParams(search).get(INVITE_PARAMETER);
    return code !== null && INVITE_CODE_PATTERN.test(code) ? code : null;
}

/** The same address without the invite, so an answered invite is not asked again on reload. */
export function withoutInvite({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
    const params = new URLSearchParams(search);
    params.delete(INVITE_PARAMETER);
    const rest = params.toString();
    return `${pathname}${rest ? `?${rest}` : ''}${hash}`;
}
