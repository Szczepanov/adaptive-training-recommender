/** Everything the automatic shift decides from, read once (ADR-0055). */
import { occupiesDate } from '../engine/externalPlacement';
import type { DataState } from '../engine/dataState';
import type { ExternalPlanHeader, ExternalWeekday, FixedActivity } from '../engine/models';
import { activeExternalPlanService, planEndDate, type ActiveExternalPlan } from '../services/activeExternalPlanService';
import { externalPlanService } from '../services/externalPlanService';
import { planViewFixedActivityWindow } from '../services/externalPlanSupersession';
import { fixedActivityService } from '../services/fixedActivityService';
import { addDaysToLocalDateString } from '../utils/localDate';
import { MAX_DAYS_PAST_PLAN, missedSessions, planShift, type PlanShiftInput, type ShiftResult } from './planShift';
import type { PlacementMeta } from './placementMeta';
import { executionEvidence, readExecutions, unexplainedSessions } from './shiftEvidence';

export interface ShiftState {
    active: ActiveExternalPlan;
    meta: PlacementMeta | null;
    input: Omit<PlanShiftInput, 'trainingDays' | 'startOn'>;
    /** When a different plan takes over, or null. A new revision of this plan does not change that. */
    otherPlanFrom: string | null;
    /** Any session, from this plan or not, has been started today. */
    startedToday: boolean;
    /** Date of the last completed session since the plan started. */
    lastTrained: string | null;
}

export type ShiftStateRead =
    | { kind: 'ready'; state: ShiftState }
    | { kind: 'no_plan' }
    /** Something could not be read: nothing may move. */
    | { kind: 'incomplete' };

/** Identifies one "Did you do it?" answer: the same session missed on a new date is asked again. */
export const missedAnswerKey = (sessionId: string, date: string): string => `${sessionId}@${date}`;

const INCOMPLETE = { kind: 'incomplete' } as const;
const valuesOf = <T>(state: DataState<T[]>): T[] | null =>
    state.status === 'AVAILABLE' ? state.data : state.status === 'MISSING' ? [] : null;

async function shownFixedActivities(userId: string, date: string): Promise<FixedActivity[] | null> {
    const window = planViewFixedActivityWindow(date);
    return valuesOf(await fixedActivityService.getActivitiesInRangeState(userId, window.start, window.end));
}

/**
 * The plan governing today, or the one that ended within the last two weeks: a session missed
 * on a plan's final day is noticed only after the plan has ended.
 */
async function currentPlan(userId: string, today: string): Promise<DataState<ActiveExternalPlan>> {
    const fixed = await shownFixedActivities(userId, today);
    if (!fixed) return { status: 'UNAVAILABLE', operation: 'read fixed activities', retryable: true };
    const state = await activeExternalPlanService.getActivePlanState(userId, today, fixed);
    if (state.status !== 'MISSING') return state;
    const earlier = await activeExternalPlanService.getActivePlanStatesInRange(userId,
        addDaysToLocalDateString(today, -MAX_DAYS_PAST_PLAN), addDaysToLocalDateString(today, -1), fixed);
    return [...earlier].reverse().find(item => item.status !== 'MISSING') ?? state;
}

/**
 * The plan or revision that takes over on a later date: one published for tomorrow, or a plan
 * that has not started yet. Null when there is none or the current plan keeps those dates.
 */
export async function readUpcomingPlan(userId: string, today: string): Promise<DataState<ActiveExternalPlan>> {
    const planIds = await externalPlanService.listPlanIds(userId);
    if (planIds.status !== 'AVAILABLE') return planIds;
    const headers = await Promise.all(planIds.data.map(id => externalPlanService.getHeaderState(userId, id)));
    const unavailable = headers.find(state => state.status === 'UNAVAILABLE');
    if (unavailable) return unavailable;
    const [next] = headers.flatMap(state => state.status === 'AVAILABLE' && startOf(state.data) > today ? [state.data] : [])
        .sort((left, right) => right.importedAt.localeCompare(left.importedAt));
    if (!next) return { status: 'MISSING' };
    const fixed = await shownFixedActivities(userId, startOf(next));
    if (!fixed) return { status: 'UNAVAILABLE', operation: 'read fixed activities', retryable: true };
    const state = await activeExternalPlanService.getActivePlanState(userId, startOf(next), fixed);
    const isNext = state.status !== 'AVAILABLE' || (state.data.plan.planId === next.planId && state.data.plan.revision === next.revision);
    return isNext ? state : { status: 'MISSING' };
}

/** The first date a header's revision is shown on. */
export const startOf = (header: Pick<ExternalPlanHeader, 'supersededFrom' | 'startDate'>): string =>
    header.supersededFrom && header.supersededFrom > header.startDate ? header.supersededFrom : header.startDate;

/** When this revision took over and when another one will: dates outside belong to other plans. */
async function effectiveRange(userId: string, active: ActiveExternalPlan, today: string): Promise<{ from: string; until: string | null; otherPlanFrom: string | null } | null> {
    const { header } = active;
    const [activations, planIds] = await Promise.all([
        externalPlanService.getActivationState(userId, header.planId), externalPlanService.listPlanIds(userId)]);
    if (activations.status !== 'AVAILABLE' || planIds.status !== 'AVAILABLE') return null;
    const [newest, ...others] = await Promise.all([header.planId, ...planIds.data.filter(id => id !== header.planId)]
        .map(id => externalPlanService.getHeaderState(userId, id)));
    if ([newest, ...others].some(state => state.status === 'UNAVAILABLE')) return null;
    // A newer revision may be in effect already although its first week comes later.
    const starts = [...activations.data.map(item => item.effectiveFrom), ...(newest.status === 'AVAILABLE' ? [startOf(newest.data)] : [])];
    const otherStarts: string[] = [];
    let from = header.supersededFrom ?? header.startDate;
    for (const other of others) {
        if (other.status !== 'AVAILABLE') continue;
        const start = startOf(other.data);
        // The newest import wins the dates both cover, but running late must not hide a plan that follows.
        if (other.data.importedAt <= header.importedAt) {
            if (start > planEndDate(active.plan)) otherStarts.push(start);
            continue;
        }
        const end = planEndDate(other.data);
        if (start > today) otherStarts.push(start);
        else if (end < today && end >= from) from = addDaysToLocalDateString(end, 1);
    }
    const firstAfterToday = (dates: string[]) => dates.filter(date => date > today).sort()[0] ?? null;
    return { from, until: firstAfterToday([...starts, ...otherStarts]), otherPlanFrom: firstAfterToday(otherStarts) };
}

export async function readShiftState(userId: string, today: string,
    options: { askAboutActivities?: boolean; notDone?: ReadonlySet<string> } = {}): Promise<ShiftStateRead> {
    const plan = await currentPlan(userId, today);
    if (plan.status === 'MISSING') return { kind: 'no_plan' };
    if (plan.status !== 'AVAILABLE') return INCOMPLETE;
    return readStateOf(userId, today, plan.data, options);
}

async function readStateOf(userId: string, today: string, active: ActiveExternalPlan,
    options: { askAboutActivities?: boolean; notDone?: ReadonlySet<string> }): Promise<ShiftStateRead> {
    const horizon = addDaysToLocalDateString(planEndDate(active.plan), MAX_DAYS_PAST_PLAN);
    const [range, meta, fixedState, executions] = await Promise.all([
        effectiveRange(userId, active, today),
        active.placement ? externalPlanService.getPlacementMeta(userId, active.placement) : null,
        fixedActivityService.getActivitiesInRangeState(userId, active.plan.startDate < today ? active.plan.startDate : today, horizon),
        readExecutions(userId, active.plan.startDate, today),
    ]);
    const fixed = valuesOf(fixedState);
    if (!range || !fixed || !executions) return INCOMPLETE;

    const evidence = executionEvidence(executions, active.plan.planId);
    const input = {
        plan: active.plan, overlay: active.placement, placed: active.placed, effectiveFrom: range.from, nextEffectiveFrom: range.until,
        // A past activity still held its day, whether or not it was done.
        today, blockedDates: new Set(fixed.filter(item => !item.isCompleted || item.date < today).map(item => item.date)),
        evidence, previousMissedSince: meta?.autoShift?.missedSince ?? null,
    };
    if (options.askAboutActivities !== false) {
        const unanswered = missedSessions(input).filter(item => !options.notDone?.has(missedAnswerKey(item.session.id, item.date)));
        const unexplained = await unexplainedSessions(userId, unanswered);
        if (!unexplained) return INCOMPLETE;
        for (const sessionId of unexplained) evidence.set(sessionId, 'possible');
    }
    const completedOn = executions.filter(item => item.state === 'completed').map(item => item.date).sort();
    return { kind: 'ready', state: { active, meta, input, otherPlanFrom: range.otherPlanFrom,
        startedToday: executions.some(item => item.date === today), lastTrained: completedOn[completedOn.length - 1] ?? null } };
}

/** The same facts about the plan that takes over later, for a coach who is still editing it. */
export async function readUpcomingState(userId: string, today: string): Promise<ShiftStateRead> {
    const plan = await readUpcomingPlan(userId, today);
    if (plan.status === 'MISSING') return { kind: 'no_plan' };
    return plan.status === 'AVAILABLE' ? readStateOf(userId, today, plan.data, { askAboutActivities: false }) : INCOMPLETE;
}

export const decideShift = (state: ShiftState, trainingDays: readonly ExternalWeekday[], startOn?: string): ShiftResult =>
    planShift({ ...state.input, trainingDays, ...(startOn ? { startOn } : {}) });

/** Sessions still to do on a date. */
export const openSessionsOn = (state: ShiftState, date: string): ActiveExternalPlan['placed'] => state.active.placed.filter(item =>
    item.date === date && occupiesDate(item.status) && item.status !== 'completed' && state.input.evidence.get(item.session.id) !== 'completed');
