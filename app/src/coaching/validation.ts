/** Strict readers for the four ADR-0055 documents. Bounds mirror `app/rules/11-coaching.rules`. */
import type { ExternalWeekday } from '../engine/models';
import {
    ALL_TRAINING_DAYS,
    COACH_CHANGE_AREAS,
    COACH_CONSENT_VERSION,
    COACH_NAME_MAX_LENGTH,
    COACH_SUMMARY_MAX_LENGTH,
    type CoachChangeWithId,
    type CoachGrant,
    type CoachInviteWithCode,
    type CoachingSettings,
} from './models';

export const INVITE_CODE_PATTERN = /^[0-9a-f]{32}$/;
const CHANGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const INVITE_KEYS = ['coachUid', 'coachName', 'status', 'createdAt', 'expiresAt', 'acceptedBy', 'athleteName'];
const GRANT_KEYS = ['userId', 'coachUid', 'coachName', 'status', 'consentVersion', 'inviteCode', 'grantedAt', 'revokedAt', 'lastChangeId'];
const CHANGE_KEYS = ['userId', 'coachUid', 'area', 'summary', 'createdAt'];
const SETTINGS_KEYS = ['userId', 'autoShiftEnabled', 'trainingDays', 'createdAt', 'updatedAt'];

function withExactKeys(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const data = raw as Record<string, unknown>;
    return Object.keys(data).length === keys.length && keys.every(key => key in data) ? data : null;
}

function isBoundedString(value: unknown, max: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isTimestamp(value: unknown): boolean {
    return !!value && typeof (value as { toMillis?: unknown }).toMillis === 'function';
}

export function isTrainingDayList(value: unknown): value is ExternalWeekday[] {
    return Array.isArray(value)
        && value.length >= 1
        && value.length <= ALL_TRAINING_DAYS.length
        && new Set(value).size === value.length
        && value.every(day => ALL_TRAINING_DAYS.includes(day as ExternalWeekday));
}

export function parseCoachInvite(raw: unknown, code: string): CoachInviteWithCode | null {
    const data = withExactKeys(raw, INVITE_KEYS);
    if (!data || !INVITE_CODE_PATTERN.test(code)) return null;
    const valid = isBoundedString(data.coachUid, 128)
        && isBoundedString(data.coachName, COACH_NAME_MAX_LENGTH)
        && ['open', 'accepted', 'cancelled'].includes(data.status as string)
        && isTimestamp(data.createdAt)
        && isTimestamp(data.expiresAt)
        && (data.acceptedBy === null || isBoundedString(data.acceptedBy, 128))
        && (data.athleteName === null || isBoundedString(data.athleteName, COACH_NAME_MAX_LENGTH));
    return valid ? { ...(data as unknown as CoachInviteWithCode), code } : null;
}

export function parseCoachGrant(raw: unknown, athleteId: string, coachUid: string): CoachGrant | null {
    const data = withExactKeys(raw, GRANT_KEYS);
    if (!data) return null;
    const revocationMatches = (data.status === 'active' && data.revokedAt === null)
        || (data.status === 'revoked' && isTimestamp(data.revokedAt));
    const valid = data.userId === athleteId
        && data.coachUid === coachUid
        && isBoundedString(data.coachName, COACH_NAME_MAX_LENGTH)
        && revocationMatches
        && data.consentVersion === COACH_CONSENT_VERSION
        && typeof data.inviteCode === 'string' && INVITE_CODE_PATTERN.test(data.inviteCode)
        && isTimestamp(data.grantedAt)
        && (data.lastChangeId === null || (typeof data.lastChangeId === 'string' && CHANGE_ID_PATTERN.test(data.lastChangeId)));
    return valid ? { ...(data as unknown as CoachGrant) } : null;
}

export function parseCoachChange(raw: unknown, athleteId: string, id: string): CoachChangeWithId | null {
    const data = withExactKeys(raw, CHANGE_KEYS);
    if (!data || !CHANGE_ID_PATTERN.test(id)) return null;
    const valid = data.userId === athleteId
        && isBoundedString(data.coachUid, 128)
        && (COACH_CHANGE_AREAS as readonly unknown[]).includes(data.area)
        && isBoundedString(data.summary, COACH_SUMMARY_MAX_LENGTH)
        && isTimestamp(data.createdAt);
    return valid ? { ...(data as unknown as CoachChangeWithId), id } : null;
}

export function parseCoachingSettings(raw: unknown, athleteId: string): CoachingSettings | null {
    const data = withExactKeys(raw, SETTINGS_KEYS);
    if (!data) return null;
    const valid = data.userId === athleteId
        && typeof data.autoShiftEnabled === 'boolean'
        && isTrainingDayList(data.trainingDays)
        && isTimestamp(data.createdAt)
        && isTimestamp(data.updatedAt);
    return valid ? { ...(data as unknown as CoachingSettings) } : null;
}
