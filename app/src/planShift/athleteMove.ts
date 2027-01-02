/**
 * An athlete moving a session of an imported plan to another day, or to another position on the
 * same day. Pure: it validates the target and returns the whole overlay to save. The same rules
 * serve the drag handle and the Move panel.
 */
import { occupiesDate, resolvePlacement, resolveRestDatesByDate } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalTrainingPlan, FixedActivity } from '../engine/models';
import type { PlacementReason } from '../ledger/models';
import type { ActiveExternalPlan, GovernedPlanDay } from '../services/activeExternalPlanService';
import { firstDayOf, isPreStartDate } from '../services/preStartWindow';
import { compareDefaultOrder, sortDaySessions, type DayOrderedSession } from './dayOrder';

/** A new move may not leave more than this many open sessions on a day. Authored days may hold more. */
export const MAX_OPEN_SESSIONS_PER_DAY = 3;

export interface SessionMove {
    sessionId: string;
    fromDate: string;
    toDate: string;
    /** Index among the other sessions of the target day; beyond the end means last. */
    position: number;
    reason?: PlacementReason | null;
}

export interface MoveContext {
    today: string;
    /** The dates shown, each with the plan that governs it. */
    days: readonly GovernedPlanDay[];
    fixedActivities: readonly FixedActivity[];
}

export type MovePlan =
    | { kind: 'noop' }
    | { kind: 'refused'; message: string }
    | { kind: 'save'; assignments: ExternalPlacementAssignment[] };

export const isSameRevision = (left: ActiveExternalPlan, right: ActiveExternalPlan): boolean =>
    left.plan.planId === right.plan.planId && left.plan.revision === right.plan.revision;

const isOpen = (item: DayOrderedSession): boolean => item.status === 'planned' || item.status === 'moved';

/** Open, not fixed, not started, and dated today or later. */
export function isMovable(item: DayOrderedSession, today: string, startedSessionIds: ReadonlySet<string> = new Set()): boolean {
    return isOpen(item) && item.session.placement.flexibility !== 'fixed' && item.date >= today
        && !startedSessionIds.has(item.session.id);
}

/** The sessions a plan shows on a date, in display order. */
export function sessionsOnDay(source: ActiveExternalPlan, date: string): DayOrderedSession[] {
    return sortDaySessions(source.placed.filter(item => item.date === date && occupiesDate(item.status)));
}

/** Why a session of `source` may not move onto `date`, or null when it may. */
export function refuseTargetDate(source: ActiveExternalPlan, date: string, context: MoveContext): string | null {
    const day = context.days.find(item => item.date === date);
    if (date < context.today || !day) return 'Choose today or a later day in this week.';
    if (day.active && !isSameRevision(day.active, source)) return `${date} belongs to another imported plan.`;
    if (!day.active && !isPreStartDate(firstDayOf(source.header), date)) return `${date} is outside this plan.`;
    if (resolveRestDatesByDate(source.plan).has(date)) return `${date} is a rest day in your plan.`;
    if (context.fixedActivities.some(activity => !activity.isCompleted && activity.date === date)) {
        return `${date} already has a fixed activity.`;
    }
    return null;
}

interface Layout { date: string; index: number }

const prerequisiteOf = (session: ActiveExternalPlan['plan']['sessions'][number]): string | undefined =>
    'intraday' in session ? (session.intraday as { afterSessionId?: string } | undefined)?.afterSessionId : undefined;

/** A dependent session may not come before its prerequisite, by date or within the day. */
function dependencyProblem(source: ActiveExternalPlan, movedId: string, toDate: string, nextDay: readonly DayOrderedSession[]): string | null {
    const layout = new Map<string, Layout>(source.placed.filter(item => occupiesDate(item.status))
        .map(item => [item.session.id, { date: item.date, index: sessionsOnDay(source, item.date).findIndex(other => other.session.id === item.session.id) }]));
    nextDay.forEach((item, index) => layout.set(item.session.id, { date: toDate, index }));
    const title = (id: string) => source.plan.sessions.find(item => item.id === id)?.title ?? 'another session';
    for (const session of source.plan.sessions) {
        const before = prerequisiteOf(session);
        if (!before || (session.id !== movedId && before !== movedId)) continue;
        const dependent = layout.get(session.id);
        const prerequisite = layout.get(before);
        if (!dependent || !prerequisite) continue;
        if (dependent.date < prerequisite.date || (dependent.date === prerequisite.date && dependent.index < prerequisite.index)) {
            return `“${title(session.id)}” has to come after “${title(before)}”.`;
        }
    }
    return null;
}

const withoutOrder = ({ dayOrder: _dayOrder, ...rest }: ExternalPlacementAssignment): ExternalPlacementAssignment => {
    void _dayOrder;
    return rest;
};

/** The overlay with the move applied: the moved session, and the order of its target day. */
function assignmentsFor(source: ActiveExternalPlan, moved: DayOrderedSession, move: SessionMove,
    nextDay: readonly DayOrderedSession[]): ExternalPlacementAssignment[] {
    const existing = new Map((source.placement?.assignments ?? []).map(item => [item.sessionId, item]));
    const current = (item: DayOrderedSession): ExternalPlacementAssignment =>
        existing.get(item.session.id) ?? { sessionId: item.session.id, date: item.date, status: item.status };
    const isDateChange = move.toDate !== move.fromDate;
    const defaultOrder = [...nextDay].sort(compareDefaultOrder);
    const needsOrder = nextDay.length > 1 && nextDay.some((item, index) => item !== defaultOrder[index]);
    const changed = nextDay.flatMap((item, index): ExternalPlacementAssignment[] => {
        const isMoved = item.session.id === moved.session.id;
        const base: ExternalPlacementAssignment = isMoved && isDateChange
            ? { sessionId: item.session.id, date: move.toDate, status: 'moved', reason: move.reason ?? null, movedFrom: move.fromDate }
            : current(item);
        if (needsOrder) return [{ ...withoutOrder(base), dayOrder: index + 1 }];
        const isStale = existing.get(item.session.id)?.dayOrder !== undefined;
        return isMoved || isStale ? [withoutOrder(base)] : [];
    });
    // The day it leaves keeps a chosen order only while that still differs from the usual one.
    const remaining = isDateChange ? sessionsOnDay(source, move.fromDate).filter(item => item.session.id !== moved.session.id) : [];
    const isUsual = [...remaining].sort(compareDefaultOrder).every((item, index) => item === remaining[index]);
    const released = isUsual ? remaining.filter(item => existing.get(item.session.id)?.dayOrder !== undefined)
        .map(item => withoutOrder(current(item))) : [];
    const byId = new Map([...changed, ...released].map(item => [item.sessionId, item]));
    return [...existing.values()].map(item => byId.get(item.sessionId) ?? item)
        .concat(changed.filter(item => !existing.has(item.sessionId)));
}

/**
 * A new assignment can take a day an unassigned flexible session was resolved onto, which would
 * push that session elsewhere. Every other session is pinned where it is shown now.
 */
function pinDisplaced(source: ActiveExternalPlan, movedId: string, assignments: ExternalPlacementAssignment[],
    fixedActivities: readonly FixedActivity[]): ExternalPlacementAssignment[] {
    const overlay = { userId: '', planId: source.plan.planId, revision: source.plan.revision, updatedAt: '', assignments };
    const resolved = new Map(resolvePlacement(source.plan as ExternalTrainingPlan, overlay, { fixedActivities })
        .map(item => [item.session.id, item.date]));
    const assigned = new Set(assignments.map(item => item.sessionId));
    const displaced = source.placed.filter(item => item.session.id !== movedId && !assigned.has(item.session.id)
        && resolved.get(item.session.id) !== item.date);
    if (displaced.length === 0) return assignments;
    return pinDisplaced(source, movedId, [...assignments,
        ...displaced.map(item => ({ sessionId: item.session.id, date: item.date, status: item.status }))], fixedActivities);
}

export function planAthleteMove(source: ActiveExternalPlan, move: SessionMove, context: MoveContext): MovePlan {
    const moved: DayOrderedSession | undefined = source.placed.find(item => item.session.id === move.sessionId && item.date === move.fromDate);
    if (!moved || !isMovable(moved, context.today)) return { kind: 'refused', message: 'That session cannot be moved.' };
    const isDateChange = move.toDate !== move.fromDate;
    const others = sessionsOnDay(source, move.toDate).filter(item => item.session.id !== move.sessionId);
    const position = Math.max(0, Math.min(move.position, others.length));
    const nextDay = [...others.slice(0, position), moved, ...others.slice(position)];
    if (!isDateChange && sessionsOnDay(source, move.toDate).every((item, index) => item.session.id === nextDay[index].session.id)) {
        return { kind: 'noop' };
    }
    const dateProblem = isDateChange ? refuseTargetDate(source, move.toDate, context) : null;
    if (dateProblem) return { kind: 'refused', message: dateProblem };
    if (isDateChange && others.filter(isOpen).length >= MAX_OPEN_SESSIONS_PER_DAY) {
        return { kind: 'refused', message: `${move.toDate} already has ${MAX_OPEN_SESSIONS_PER_DAY} sessions.` };
    }
    const dependency = dependencyProblem(source, move.sessionId, move.toDate, nextDay);
    if (dependency) return { kind: 'refused', message: dependency };
    const assignments = assignmentsFor(source, moved, move, nextDay);
    return { kind: 'save', assignments: pinDisplaced(source, move.sessionId, assignments, context.fixedActivities) };
}
