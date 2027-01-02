/**
 * Turns the schedule as it is shown today into the content of the next plan revision (ADR-0055).
 * A new revision normally starts from its authored dates, which would undo every move; this
 * writes the shown dates into it instead. Pure: content is never changed, only placement.
 */
import { impliedDate, occupiesDate, resolvePlacement, type PlacedSession } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalTrainingPlan, FixedActivity } from '../engine/models';
import { EXTERNAL_PLAN_SCHEMA_V6, type ExternalPlanSessionV6, type ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { isDefinitionBearingExternalPlan, type AnyExternalTrainingPlan } from '../sessions/externalPlanV2';
import { addDaysToLocalDateString, getDayDiff } from '../utils/localDate';
import { compareDefaultOrder, sortDaySessions, type DayOrderedSession } from './dayOrder';
import { weekdayOfDate } from './planShift';

export const MAX_PLAN_WEEKS = 26;

export class PlanRebaseError extends Error {
    readonly code: 'too_long' | 'before_start' | 'unsupported_format';

    constructor(code: PlanRebaseError['code'], message: string) {
        super(message);
        this.name = 'PlanRebaseError';
        this.code = code;
    }
}

export type ShownSession = Pick<PlacedSession, 'date' | 'status'> & { session: { id: string } };

/** The plan week and weekday a calendar date falls on. */
export function planDayOf(startDate: string, date: string): { week: number; preferredDay: ReturnType<typeof weekdayOfDate> } {
    const offset = getDayDiff(date, startDate);
    if (offset < 0) throw new PlanRebaseError('before_start', 'A session cannot be planned before the plan starts.');
    return { week: Math.floor(offset / 7) + 1, preferredDay: weekdayOfDate(date) };
}

/** Weeks needed to hold these dates, never fewer than the plan already has. */
export function weeksNeeded(startDate: string, weekCount: number, dates: readonly string[]): number {
    const weeks = Math.max(weekCount, ...dates.map(date => planDayOf(startDate, date).week));
    if (weeks > MAX_PLAN_WEEKS) {
        throw new PlanRebaseError('too_long', 'This plan is now longer than 26 weeks. Remove sessions or start a new plan.');
    }
    return weeks;
}

/** Every week-relative field moved `weeks` later, so an earlier start date keeps all dates. */
function startingEarlier(plan: ExternalTrainingPlanV6, weeks: number): ExternalTrainingPlanV6 {
    if (weeks === 0) return plan;
    if (plan.weekCount + weeks > MAX_PLAN_WEEKS) {
        throw new PlanRebaseError('too_long', 'This plan is now longer than 26 weeks. Remove sessions or start a new plan.');
    }
    return {
        ...plan,
        startDate: addDaysToLocalDateString(plan.startDate, -weeks * 7),
        weekCount: plan.weekCount + weeks,
        sessions: plan.sessions.map(session => ({ ...session, placement: { ...session.placement, week: session.placement.week + weeks } })),
        ...(plan.restDays ? { restDays: plan.restDays.map(day => ({ ...day, week: day.week + weeks })) } : {}),
        ...(plan.intentBlocks ? { intentBlocks: plan.intentBlocks.map(block => ({ ...block, startWeek: block.startWeek + weeks,
            endWeek: block.endWeek + weeks, nextReviewWeek: block.nextReviewWeek + weeks })) } : {}),
    };
}

const slotOf = (session: ExternalPlanSessionV6): string => `${session.placement.week}:${session.placement.preferredDay}`;

/**
 * A same-day bundle is valid only while its members share one date. A bundle that was split,
 * lost a member, or now meets another bundle of the same name keeps its sessions as plain ones.
 */
function keepIntactBundles(before: readonly ExternalPlanSessionV6[], after: readonly ExternalPlanSessionV6[]): ExternalPlanSessionV6[] {
    const groupOf = new Map(before.flatMap(item => item.intraday ? [[item.id, `${item.placement.week}:${item.intraday.bundleId}`] as const] : []));
    const sizes = new Map<string, number>();
    for (const group of groupOf.values()) sizes.set(group, (sizes.get(group) ?? 0) + 1);
    const members = new Map<string, ExternalPlanSessionV6[]>();
    const claims = new Map<string, Set<string>>();
    for (const session of after) {
        const group = groupOf.get(session.id);
        if (!group || !session.intraday) continue;
        members.set(group, [...members.get(group) ?? [], session]);
        const name = `${session.placement.week}:${session.intraday.bundleId}`;
        claims.set(name, (claims.get(name) ?? new Set()).add(group));
    }
    return after.map(session => {
        const group = groupOf.get(session.id);
        if (!group || !session.intraday) return session;
        const bundle = members.get(group) ?? [];
        const isIntact = bundle.length === sizes.get(group) && new Set(bundle.map(slotOf)).size === 1
            && claims.get(`${session.placement.week}:${session.intraday.bundleId}`)?.size === 1;
        if (isIntact) return session;
        const { intraday: _intraday, ...plain } = session;
        void _intraday;
        return plain;
    });
}

export function rebasePlan(plan: AnyExternalTrainingPlan, shown: readonly ShownSession[]): ExternalTrainingPlanV6 {
    if (!isDefinitionBearingExternalPlan(plan)) {
        throw new PlanRebaseError('unsupported_format', 'This plan uses an older format that cannot be edited here. Paste a new version instead.');
    }
    const authored = plan as unknown as ExternalTrainingPlanV6;
    const dates = new Map(shown.filter(item => occupiesDate(item.status)).map(item => [item.session.id, item.date]));
    const earliest = [...dates.values()].sort()[0];
    // A session moved ahead of the start moves the start back by whole weeks: it stays a Monday.
    const source = startingEarlier(authored, earliest && earliest < authored.startDate
        ? Math.ceil(getDayDiff(authored.startDate, earliest) / 7) : 0);
    const sessions = source.sessions.flatMap(session => {
        const date = dates.get(session.id);
        if (!date) return [];
        // An inherited replacement names a session two revisions back, which import rejects.
        const { replacesSessionId: _replaced, ...kept } = session;
        void _replaced;
        return [{ ...kept, placement: { ...kept.placement, ...planDayOf(source.startDate, date),
            flexibility: kept.placement.flexibility === 'fixed' ? 'fixed' as const : 'preferred' as const } }];
    });
    return {
        ...source,
        schema: EXTERNAL_PLAN_SCHEMA_V6,
        revision: source.revision + 1,
        weekCount: weeksNeeded(source.startDate, source.weekCount, [...dates.values()]),
        restDays: source.restDays ?? [],
        sessions: keepIntactBundles(source.sessions, sessions),
    };
}

/**
 * Puts sessions of an edited draft back as `stored` has them, on the calendar dates given. The
 * draft may start later than `stored`, so a week number cannot be copied across: the date is,
 * and the draft starts whole weeks earlier when it has to. Other sessions keep their dates.
 */
export function restoreSessions(draft: ExternalTrainingPlanV6, stored: ExternalTrainingPlanV6,
    dates: ReadonlyMap<string, string>): ExternalTrainingPlanV6 {
    if (dates.size === 0) return draft;
    const earliest = [...dates.values()].sort()[0];
    const source = startingEarlier(draft, earliest < draft.startDate ? Math.ceil(getDayDiff(draft.startDate, earliest) / 7) : 0);
    const restored = new Map(stored.sessions.flatMap(session => {
        const date = dates.get(session.id);
        return date ? [[session.id, { ...session, placement: { ...session.placement, ...planDayOf(source.startDate, date) } }] as const] : [];
    }));
    // A replacement for a session that is back would name one that is still in the plan.
    const kept = source.sessions.map(session => {
        if (restored.has(session.id)) return restored.get(session.id)!;
        if (!session.replacesSessionId || !restored.has(session.replacesSessionId)) return session;
        const { replacesSessionId: _replaced, ...plain } = session;
        void _replaced;
        return plain;
    });
    const sessions = [...kept, ...[...restored.values()].filter(session => !kept.some(item => item.id === session.id))];
    return {
        ...source,
        weekCount: weeksNeeded(source.startDate, source.weekCount, [...dates.values()]),
        sessions: keepIntactBundles(stored.sessions, sessions),
    };
}

export interface CarriedPlacement {
    /** Sessions that need a saved entry to be shown at all: those moved ahead of the start. */
    pinned?: ReadonlySet<string>;
    /** The athlete's chosen day positions in the revision being replaced. */
    dayOrders?: ReadonlyMap<string, number>;
}

/** Positions for the days whose carried order differs from the order the new revision would show. */
function carriedOrders(plan: ExternalTrainingPlanV6, dayOrders: ReadonlyMap<string, number>): Map<string, number> {
    const days = new Map<string, DayOrderedSession[]>();
    plan.sessions.forEach((session, planIndex) => {
        const date = impliedDate(plan, session);
        const dayOrder = dayOrders.get(session.id);
        days.set(date, [...days.get(date) ?? [], { session, date, status: 'planned', moved: false, planIndex,
            ...(dayOrder !== undefined ? { dayOrder } : {}) }]);
    });
    return new Map([...days.values()].flatMap(items => {
        const wanted = sortDaySessions(items);
        const usual = [...items].sort(compareDefaultOrder);
        return wanted.every((item, index) => item === usual[index]) ? []
            : wanted.map((item, index) => [item.session.id, index + 1] as const);
    }));
}

/**
 * Placement to store with the revision: completed marks, any session the resolver would not put
 * on its own authored day (a fixed session, a fixed activity or a rest day is already there),
 * and what is carried over from the replaced revision.
 */
export function placementForRevision(plan: ExternalTrainingPlanV6, completed: ReadonlySet<string>,
    fixedActivities: readonly FixedActivity[] = [], carried: CarriedPlacement = {}): ExternalPlacementAssignment[] {
    const resolved = new Map(resolvePlacement(plan as unknown as ExternalTrainingPlan, null, { fixedActivities }).map(item => [item.session.id, item.date]));
    const orders = carriedOrders(plan, carried.dayOrders ?? new Map());
    return plan.sessions.flatMap((session): ExternalPlacementAssignment[] => {
        const date = impliedDate(plan, session);
        const dayOrder = orders.get(session.id);
        const order = dayOrder === undefined ? {} : { dayOrder };
        if (completed.has(session.id)) return [{ sessionId: session.id, date, status: 'completed', ...order }];
        const isImplied = resolved.get(session.id) === date && dayOrder === undefined && !carried.pinned?.has(session.id);
        return isImplied ? [] : [{ sessionId: session.id, date, status: 'planned', ...order }];
    });
}
