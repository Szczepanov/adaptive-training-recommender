/** Everything the automatic shift decides from, read once (ADR-0055). */
import { occupiesDate } from '../engine/externalPlacement';
import type { DataState } from '../engine/dataState';
import type { ExternalWeekday } from '../engine/models';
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

/**
 * The plan governing today, or the one that ended within the last two weeks: a session missed
 * on a plan's final day is noticed only after the plan has ended.
 */
async function currentPlan(userId: string, today: string): Promise<DataState<ActiveExternalPlan>> {
    const window = planViewFixedActivityWindow(today);
    const fixed = valuesOf(await fixedActivityService.getActivitiesInRangeState(userId, window.start, window.end));
    if (!fixed) return { status: 'UNAVAILABLE', operation: 'read fixed activities', retryable: true };
    const state = await activeExternalPlanService.getActivePlanState(userId, today, fixed);
    if (state.status !== 'MISSING') return state;
    const earlier = await activeExternalPlanService.getActivePlanStatesInRange(userId,
        addDaysToLocalDateString(today, -MAX_DAYS_PAST_PLAN), addDaysToLocalDateString(today, -1), fixed);
    return [...earlier].reverse().find(item => item.status !== 'MISSING') ?? state;
}

/** When this revision took over and when another one will: dates outside belong to other plans. */
async function effectiveRange(userId: string, active: ActiveExternalPlan, today: string): Promise<{ from: string; until: string | null } | null> {
    const { header } = active;
    const [activations, planIds] = await Promise.all([
        externalPlanService.getActivationState(userId, header.planId), externalPlanService.listPlanIds(userId)]);
    if (activations.status !== 'AVAILABLE' || planIds.status !== 'AVAILABLE') return null;
    const others = await Promise.all(planIds.data.filter(id => id !== header.planId)
        .map(id => externalPlanService.getHeaderState(userId, id)));
    if (others.some(state => state.status === 'UNAVAILABLE')) return null;
    const starts = activations.data.map(item => item.effectiveFrom);
    let from = header.supersededFrom ?? header.startDate;
    for (const other of others) {
        // Only a plan imported later wins the dates both cover.
        if (other.status !== 'AVAILABLE' || other.data.importedAt <= header.importedAt) continue;
        const start = [other.data.supersededFrom ?? other.data.startDate, other.data.startDate].sort()[1];
        const end = planEndDate(other.data);
        if (start > today) starts.push(start);
        else if (end < today && end >= from) from = addDaysToLocalDateString(end, 1);
    }
    return { from, until: starts.filter(date => date > today).sort()[0] ?? null };
}

export async function readShiftState(userId: string, today: string,
    options: { askAboutActivities?: boolean; notDone?: ReadonlySet<string> } = {}): Promise<ShiftStateRead> {
    const plan = await currentPlan(userId, today);
    if (plan.status === 'MISSING') return { kind: 'no_plan' };
    if (plan.status !== 'AVAILABLE') return INCOMPLETE;
    const active = plan.data;
    const horizon = addDaysToLocalDateString(planEndDate(active.plan), MAX_DAYS_PAST_PLAN);
    const [range, meta, fixedState, executions] = await Promise.all([
        effectiveRange(userId, active, today),
        active.placement ? externalPlanService.getPlacementMeta(userId, active.placement) : null,
        fixedActivityService.getActivitiesInRangeState(userId, today, horizon),
        readExecutions(userId, active.plan.startDate, today),
    ]);
    const fixed = valuesOf(fixedState);
    if (!range || !fixed || !executions) return INCOMPLETE;

    const evidence = executionEvidence(executions, active.plan.planId);
    const input = {
        plan: active.plan, overlay: active.placement, placed: active.placed, effectiveFrom: range.from, nextEffectiveFrom: range.until,
        today, blockedDates: new Set(fixed.filter(item => !item.isCompleted).map(item => item.date)),
        evidence, previousMissedSince: meta?.autoShift?.missedSince ?? null,
    };
    if (options.askAboutActivities !== false) {
        const unanswered = missedSessions(input).filter(item => !options.notDone?.has(missedAnswerKey(item.session.id, item.date)));
        const unexplained = await unexplainedSessions(userId, unanswered);
        if (!unexplained) return INCOMPLETE;
        for (const sessionId of unexplained) evidence.set(sessionId, 'possible');
    }
    const completedOn = executions.filter(item => item.state === 'completed').map(item => item.date).sort();
    return { kind: 'ready', state: { active, meta, input,
        startedToday: executions.some(item => item.date === today), lastTrained: completedOn[completedOn.length - 1] ?? null } };
}

export const decideShift = (state: ShiftState, trainingDays: readonly ExternalWeekday[], startOn?: string): ShiftResult =>
    planShift({ ...state.input, trainingDays, ...(startOn ? { startOn } : {}) });

/** Sessions still to do on a date. */
export const openSessionsOn = (state: ShiftState, date: string): ActiveExternalPlan['placed'] => state.active.placed.filter(item =>
    item.date === date && occupiesDate(item.status) && item.status !== 'completed' && state.input.evidence.get(item.session.id) !== 'completed');
