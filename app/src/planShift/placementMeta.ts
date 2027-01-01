/**
 * ADR-0055 `placement_meta/current`: who last set each session's date. Kept apart from the
 * overlay so the previous app version can still read every overlay. It describes exactly one
 * overlay version; for any other version, or when unreadable, it counts as missing.
 */
import type { ExternalPlanPlacement } from '../engine/models';
import { isValidDate } from '../engine/validation';
import type { PlacementAssignment, PlacementEvent } from '../ledger/placementHistory';

export type PlacementOrigin = 'athlete' | 'coach' | 'auto_shift';
/** A session that is not listed was last set by the athlete. */
export type PlacementSetBy = Record<string, 'coach' | 'auto_shift'>;

export interface AutoShiftRecord {
    missedSince: string;
    shiftedOn: string;
    eventId: string;
}

export interface PlacementMeta {
    userId: string;
    planId: string;
    revision: number;
    placementUpdatedAt: string;
    setBy: PlacementSetBy;
    autoShift?: AutoShiftRecord;
}

const MAX_ENTRIES = 120;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseAutoShift(raw: unknown): AutoShiftRecord | null {
    if (!isRecord(raw)) return null;
    const { missedSince, shiftedOn, eventId } = raw;
    return typeof missedSince === 'string' && isValidDate(missedSince) && typeof shiftedOn === 'string' && isValidDate(shiftedOn)
        && typeof eventId === 'string' && eventId ? { missedSince, shiftedOn, eventId } : null;
}

export function parsePlacementMeta(raw: unknown, userId: string, planId: string, revision: number): PlacementMeta | null {
    if (!isRecord(raw) || raw.userId !== userId || raw.planId !== planId || raw.revision !== revision
        || typeof raw.placementUpdatedAt !== 'string' || !isRecord(raw.setBy)) return null;
    const entries = Object.entries(raw.setBy);
    if (entries.length > MAX_ENTRIES || entries.some(([, value]) => value !== 'coach' && value !== 'auto_shift')) return null;
    const autoShift = raw.autoShift === undefined ? undefined : parseAutoShift(raw.autoShift);
    if (autoShift === null) return null;
    return { userId, planId, revision, placementUpdatedAt: raw.placementUpdatedAt,
        setBy: Object.fromEntries(entries) as PlacementSetBy, ...(autoShift ? { autoShift } : {}) };
}

/** The metadata, only when it describes this exact overlay. */
export function currentPlacementMeta(raw: unknown, overlay: ExternalPlanPlacement | null): PlacementMeta | null {
    if (!overlay) return null;
    const meta = parsePlacementMeta(raw, overlay.userId, overlay.planId, overlay.revision);
    return meta?.placementUpdatedAt === overlay.updatedAt ? meta : null;
}

const sameDecision = (left: PlacementAssignment | undefined, right: PlacementAssignment): boolean =>
    left !== undefined && left.date === right.date && left.status === right.status;

/** Attribution after one save: unchanged sessions keep theirs, the rest belong to the writer. */
export function nextSetBy(previous: readonly PlacementAssignment[], next: readonly PlacementAssignment[],
    setBy: Readonly<PlacementSetBy>, origin: PlacementOrigin): PlacementSetBy {
    const before = new Map(previous.map(item => [item.sessionId, item]));
    return Object.fromEntries(next.flatMap(item => {
        const writer = sameDecision(before.get(item.sessionId), item) ? setBy[item.sessionId] : origin;
        return writer && writer !== 'athlete' ? [[item.sessionId, writer] as const] : [];
    }));
}

/**
 * Rebuilds attribution from history. An athlete event that restores what a shift changed also
 * restores who had set it, so undoing a shift never credits the coach's dates to the athlete.
 */
export function replaySetBy(events: readonly Pick<PlacementEvent, 'recordedAt' | 'previous' | 'assignments' | 'origin'>[]): PlacementSetBy {
    let setBy: PlacementSetBy = {};
    let beforeShift: { assignments: readonly PlacementAssignment[]; setBy: PlacementSetBy } | null = null;
    for (const event of [...events].sort((left, right) => left.recordedAt.localeCompare(right.recordedAt))) {
        const origin = event.origin ?? 'athlete';
        const applied = nextSetBy(event.previous, event.assignments, setBy, origin);
        if (origin === 'athlete' && beforeShift) {
            const restored = new Map(beforeShift.assignments.map(item => [item.sessionId, item]));
            for (const item of event.assignments) {
                const writer = beforeShift.setBy[item.sessionId];
                if (writer && sameDecision(restored.get(item.sessionId), item)) applied[item.sessionId] = writer;
            }
        }
        beforeShift = origin === 'auto_shift' ? { assignments: event.previous, setBy } : null;
        setBy = applied;
    }
    return setBy;
}
