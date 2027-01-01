import type { Timestamp } from 'firebase/firestore';
import type { ExternalWeekday } from '../engine/models';

/** ADR-0055 documents. Timestamps the security rules compare are Firestore timestamps. */
export const COACH_CONSENT_VERSION = 1;
export const COACH_NAME_MAX_LENGTH = 80;
export const COACH_SUMMARY_MAX_LENGTH = 200;
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export const COACH_CHANGE_AREAS = ['goals', 'setup', 'maxes', 'plan', 'schedule'] as const;
export type CoachChangeArea = typeof COACH_CHANGE_AREAS[number];

/** `coach_invites/{code}` */
export interface CoachInvite {
    coachUid: string;
    coachName: string;
    status: 'open' | 'accepted' | 'cancelled';
    createdAt: Timestamp;
    expiresAt: Timestamp;
    acceptedBy: string | null;
    athleteName: string | null;
}
export interface CoachInviteWithCode extends CoachInvite { code: string }

/** `users/{athlete}/coach_grants/{coachUid}`: the only source of coach authority. */
export interface CoachGrant {
    userId: string;
    coachUid: string;
    coachName: string;
    status: 'active' | 'revoked';
    consentVersion: number;
    inviteCode: string;
    grantedAt: Timestamp;
    revokedAt: Timestamp | null;
    lastChangeId: string | null;
}

/** `users/{athlete}/coach_changes/{changeId}`: immutable, one per coach commit. */
export interface CoachChange {
    userId: string;
    coachUid: string;
    area: CoachChangeArea;
    summary: string;
    createdAt: Timestamp;
}
export interface CoachChangeWithId extends CoachChange { id: string }

/** `users/{athlete}/coaching_settings/profile` */
export interface CoachingSettings {
    userId: string;
    autoShiftEnabled: boolean;
    trainingDays: ExternalWeekday[];
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export const ALL_TRAINING_DAYS: readonly ExternalWeekday[] =
    ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
