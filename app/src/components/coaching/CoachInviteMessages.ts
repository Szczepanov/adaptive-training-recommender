import { inviteStatus, type InviteErrorCode } from '../../coaching/inviteService';
import type { CoachInviteWithCode } from '../../coaching/models';
import type { DataState } from '../../engine/dataState';

export const COACH_INVITE_MESSAGES: Record<InviteErrorCode, string> = {
    missing: 'This invite link does not work. Ask your coach for a new one.',
    expired: 'This invite has expired. Ask your coach for a new one.',
    used: 'This invite has already been used.',
    cancelled: 'This invite was cancelled.',
    own: 'This is your own invite. Send the link to your athlete.',
    already_active: 'This coach already has access. Nothing changed.',
    denied: 'This invite was already used or cannot be accepted. Ask your coach for a new one.',
    unavailable: 'Could not reach the server. Check your connection and try again.',
};

/** Why the invite cannot be offered, or null when it can. */
export function coachInviteProblem(state: DataState<CoachInviteWithCode>, userId: string, nowMs: number): InviteErrorCode | null {
    if (state.status === 'UNAVAILABLE') return state.retryable ? 'unavailable' : 'denied';
    if (state.status !== 'AVAILABLE') return 'missing';
    const status = inviteStatus(state.data, nowMs, userId);
    return status === 'open' ? null : status;
}
