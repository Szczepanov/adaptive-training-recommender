/**
 * ADR-0055 automatic shift: moves missed sessions, and the ones after them, to later dates in
 * the authored order. A calendar rule only: it never changes, ranks, replaces or creates a
 * session, and never moves a fixed session or an event.
 *
 * Pure: no clock and no Firestore. `planShiftService.ts` supplies the evidence and saves.
 */
import { occupiesDate, resolveRestDatesByDate, type PlacedSession } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalPlanPlacement, ExternalWeekday } from '../engine/models';
import type { AnyExternalTrainingPlan } from '../sessions/externalPlanV2';
import { addDaysToLocalDateString, getDayDiff } from '../utils/localDate';

export const LONG_GAP_DAYS = 7;
export const MAX_DAYS_PAST_PLAN = 14;

export type ShiftEvidence = 'started' | 'completed' | 'possible';
export type ShiftPauseReason = 'long_gap' | 'event' | 'no_room';

export type ShiftResult =
    | { kind: 'none' }
    /** An unlinked activity of the same kind exists on that date: ask, do not move. */
    | { kind: 'confirm'; sessions: { sessionId: string; date: string }[] }
    | { kind: 'paused'; reason: ShiftPauseReason; missedSince: string }
    | { kind: 'shift'; assignments: ExternalPlacementAssignment[]; missedSince: string };

export interface PlanShiftInput {
    plan: AnyExternalTrainingPlan;
    overlay: ExternalPlanPlacement | null;
    placed: readonly PlacedSession[];
    effectiveFrom: string;
    /**
     * Sessions the athlete moved ahead of this revision's first day. They were shown although they
     * are dated before `effectiveFrom`; nothing else that early was.
     */
    movedAhead?: ReadonlySet<string>;
    nextEffectiveFrom: string | null;
    today: string;
    /** A restart: the first missed group lands on or after this date and a long gap is ignored. */
    startOn?: string;
    trainingDays: readonly ExternalWeekday[];
    blockedDates: ReadonlySet<string>;
    evidence: ReadonlyMap<string, ShiftEvidence>;
    /** Start of the run of missed days recorded by the previous shift, if it still applies. */
    previousMissedSince: string | null;
}

const WEEKDAYS: readonly ExternalWeekday[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function weekdayOfDate(date: string): ExternalWeekday {
    const [year, month, day] = date.split('-').map(Number);
    return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

const isFixed = (item: PlacedSession): boolean => item.session.placement.flexibility === 'fixed';
const isOpen = (item: PlacedSession): boolean => item.status === 'planned' || item.status === 'moved';
/** False for a date that a later revision, or a plan imported later, has taken over. */
const isGoverned = (input: Pick<PlanShiftInput, 'nextEffectiveFrom'>, date: string): boolean =>
    input.nextEffectiveFrom === null || date < input.nextEffectiveFrom;

/** Whether this revision has shown the session on its date. */
const wasShown = (input: Pick<PlanShiftInput, 'effectiveFrom' | 'movedAhead'>, item: PlacedSession): boolean =>
    item.date >= input.effectiveFrom || input.movedAhead?.has(item.session.id) === true;

/** Open movable sessions before `today` with no record of being started or done. */
export function missedSessions(input: Pick<PlanShiftInput, 'placed' | 'effectiveFrom' | 'movedAhead' | 'today' | 'evidence'>): PlacedSession[] {
    return input.placed.filter(item => isOpen(item) && !isFixed(item)
        && item.date < input.today && wasShown(input, item)
        && input.evidence.get(item.session.id) !== 'started' && input.evidence.get(item.session.id) !== 'completed');
}

/** The first missed date of the current run. A session completed since then ended the old run. */
function runStart(input: PlanShiftInput, missed: readonly PlacedSession[]): string {
    const first = missed.reduce((earliest, item) => item.date < earliest ? item.date : earliest, missed[0].date);
    const previous = input.previousMissedSince;
    if (!previous || previous >= first) return first;
    const ended = input.placed.some(item => item.date >= previous
        && (item.status === 'completed' || input.evidence.get(item.session.id) === 'completed'));
    return ended ? first : previous;
}

function slotTest(input: PlanShiftInput): (date: string) => boolean {
    const allowed = new Set(input.trainingDays);
    const closed = new Set([...resolveRestDatesByDate(input.plan).keys(), ...input.blockedDates]);
    for (const item of input.placed) {
        const evidence = input.evidence.get(item.session.id);
        const held = item.status === 'completed' || evidence === 'started' || evidence === 'completed'
            || (isFixed(item) && occupiesDate(item.status));
        if (held) closed.add(item.date);
    }
    return date => allowed.has(weekdayOfDate(date)) && !closed.has(date);
}

function countSlots(isSlot: (date: string) => boolean, after: string, through: string): number {
    let count = 0;
    for (let date = addDaysToLocalDateString(after, 1); date <= through; date = addDaysToLocalDateString(date, 1)) {
        if (isSlot(date)) count += 1;
    }
    return count;
}

/** Original date to new date for each group, or null when one has nowhere allowed to go. */
function moveGroups(input: PlanShiftInput, dates: readonly string[], isSlot: (date: string) => boolean): Map<string, string> | null {
    const planEnd = addDaysToLocalDateString(input.plan.startDate, input.plan.weekCount * 7 - 1);
    const lastAllowed = addDaysToLocalDateString(planEnd, MAX_DAYS_PAST_PLAN);
    const isReachable = (date: string) => date <= lastAllowed && isGoverned(input, date);
    const moves = new Map<string, string>();
    const earliest = input.startOn && input.startOn > input.today ? input.startOn : input.today;
    let previous: { from: string; to: string } | null = null;
    for (const from of dates) {
        const slotsNeeded = previous ? Math.max(1, countSlots(isSlot, previous.from, from)) : 1;
        const daysNeeded = previous && getDayDiff(from, previous.from) >= 2 ? 2 : 1;
        const notBefore = previous ? from : earliest;
        let to: string = previous ? addDaysToLocalDateString(previous.to, 1) : earliest;
        let slots = 0;
        for (;; to = addDaysToLocalDateString(to, 1)) {
            if (!isReachable(to)) return null;
            if (!isSlot(to)) continue;
            slots += 1;
            if (slots >= slotsNeeded && to >= notBefore && (!previous || getDayDiff(to, previous.to) >= daysNeeded)) break;
        }
        moves.set(from, to);
        previous = { from, to };
    }
    return moves;
}

/** True when a session authored before an event would land on or after it. */
function crossesEvent(placed: readonly PlacedSession[], moves: ReadonlyMap<string, string>): boolean {
    const events = placed.filter(item => 'isEvent' in item.session && item.session.isEvent === true && occupiesDate(item.status));
    return events.some(event => [...moves].some(([from, to]) => from < event.date && to >= event.date));
}

/**
 * A day's chosen order survives a shift only when its sessions move together onto a day that
 * nothing else stays on.
 */
function keepsOrder(input: PlanShiftInput, from: string, to: string, moving: ReadonlySet<string>): boolean {
    const staying = input.placed.filter(item => occupiesDate(item.status) && !moving.has(item.session.id));
    return !staying.some(item => item.date === from || item.date === to);
}

/**
 * Every session this revision still shows from its effective date on, pinned. Unmoved sessions keep their date and
 * status, so a later change of occupancy cannot make them drift.
 */
function pinAssignments(input: PlanShiftInput, dropped: ReadonlySet<string>, moving: ReadonlySet<string>, moves: ReadonlyMap<string, string>): ExternalPlacementAssignment[] {
    const existing = input.overlay?.assignments ?? [];
    const placedById = new Map(input.placed.map(item => [item.session.id, item]));
    const next = (item: PlacedSession, current?: ExternalPlacementAssignment): ExternalPlacementAssignment => {
        const sessionId = item.session.id;
        if (dropped.has(sessionId)) return { sessionId, date: item.date, status: 'dropped' };
        const to = moving.has(sessionId) ? moves.get(item.date) : undefined;
        if (to && to !== item.date) {
            const order = current?.dayOrder !== undefined && keepsOrder(input, item.date, to, moving) ? { dayOrder: current.dayOrder } : {};
            return { sessionId, date: to, status: 'moved', movedFrom: item.date, ...order };
        }
        return current ?? { sessionId, date: item.date, status: item.status };
    };
    const assigned = new Set(existing.map(item => item.sessionId));
    return [
        ...existing.map(item => {
            const placed = placedById.get(item.sessionId);
            return placed ? next(placed, item) : item;
        }),
        ...input.placed.filter(item => !assigned.has(item.session.id) && item.date >= input.effectiveFrom && isGoverned(input, item.date))
            .map(item => next(item)),
    ];
}

export function planShift(input: PlanShiftInput): ShiftResult {
    const missed = missedSessions(input);
    if (missed.length === 0) return { kind: 'none' };

    const uncertain = missed.filter(item => input.evidence.get(item.session.id) === 'possible');
    if (uncertain.length > 0) {
        return { kind: 'confirm', sessions: uncertain.map(item => ({ sessionId: item.session.id, date: item.date })) };
    }

    const missedSince = runStart(input, missed);
    if (!input.startOn && getDayDiff(input.today, missedSince) >= LONG_GAP_DAYS) {
        return { kind: 'paused', reason: 'long_gap', missedSince };
    }

    const dropped = new Set(missed.filter(item => item.session.placement.ifMissed === 'drop').map(item => item.session.id));
    const firstMoving = missed.filter(item => !dropped.has(item.session.id)).map(item => item.date).sort()[0];
    const movable = firstMoving === undefined ? [] : input.placed.filter(item => isOpen(item) && !isFixed(item)
        && item.date >= firstMoving && wasShown(input, item) && isGoverned(input, item.date) && !dropped.has(item.session.id) && !input.evidence.has(item.session.id));
    const moves = moveGroups(input, [...new Set(movable.map(item => item.date))].sort(), slotTest(input));
    if (!moves) return { kind: 'paused', reason: 'no_room', missedSince };
    if (crossesEvent(input.placed, moves)) return { kind: 'paused', reason: 'event', missedSince };

    return { kind: 'shift', missedSince, assignments: pinAssignments(input, dropped, new Set(movable.map(item => item.session.id)), moves) };
}
