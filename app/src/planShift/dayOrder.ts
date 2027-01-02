/**
 * The order of the sessions that share a day, used by every screen that lists them (Plan week,
 * Home, outlook), so they all agree. Effective order: the athlete's `dayOrder`, else the
 * authored `intraday.order`, else the order the plan lists the sessions in. Display only: it
 * never affects recovery, adjudication or launch gating.
 */
import type { PlacedSession } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalPlanPlacement } from '../engine/models';

export type DayOrderedSession = PlacedSession & {
    /** Athlete-chosen position on the day, from the placement overlay. */
    dayOrder?: number;
    /** Position of the session in its plan. */
    planIndex?: number;
};

const rank = (value: number | undefined): number => value ?? Number.MAX_SAFE_INTEGER;

const intradayOrder = ({ session }: PlacedSession): number | undefined =>
    'intraday' in session ? (session.intraday as { order: number } | undefined)?.order : undefined;

/** The order a day has when the athlete has not chosen one. */
export function compareDefaultOrder(left: DayOrderedSession, right: DayOrderedSession): number {
    return rank(intradayOrder(left)) - rank(intradayOrder(right)) || rank(left.planIndex) - rank(right.planIndex);
}

export function compareDaySessions(left: DayOrderedSession, right: DayOrderedSession): number {
    return rank(left.dayOrder) - rank(right.dayOrder) || compareDefaultOrder(left, right);
}

/** A new array; sessions with nothing to tell them apart keep their given order. */
export const sortDaySessions = <T extends DayOrderedSession>(items: readonly T[]): T[] => [...items].sort(compareDaySessions);

/** The assignment without a chosen position on its day. */
export const withoutOrder = ({ dayOrder: _dayOrder, ...rest }: ExternalPlacementAssignment): ExternalPlacementAssignment => {
    void _dayOrder;
    return rest;
};

/** Carries each session's chosen and authored position on the placed session. */
export function annotateDayOrder(placed: readonly PlacedSession[], plan: { sessions: readonly { id: string }[] },
    placement: ExternalPlanPlacement | null): DayOrderedSession[] {
    const chosen = new Map(placement?.assignments.map(item => [item.sessionId, item.dayOrder]) ?? []);
    const index = new Map(plan.sessions.map((session, position) => [session.id, position]));
    return placed.map(item => {
        const dayOrder = chosen.get(item.session.id);
        return { ...item, planIndex: index.get(item.session.id), ...(dayOrder !== undefined ? { dayOrder } : {}) };
    });
}
