/** Opens an athlete's current plan for editing and publishes the result as a new revision. */
import type { ExternalPlacementAssignment, FixedActivity } from '../engine/models';
import { getDb } from '../firebase';
import { SessionStartedError } from '../planShift/errors';
import { openSessionSlots } from '../planShift/planShiftService';
import { planShift } from '../planShift/planShift';
import { MAX_PLAN_WEEKS, PlanRebaseError, placementForRevision, rebasePlan, restoreSessions, type CarriedPlacement } from '../planShift/rebasePlan';
import { assertNotStarted } from '../planShift/sessionStartGuard';
import { executionEvidence, readExecutions } from '../planShift/shiftEvidence';
import { readShiftState, readUpcomingState, type ShiftState } from '../planShift/shiftState';
import { activeExternalPlanService, planEndDate, type ActiveExternalPlan } from '../services/activeExternalPlanService';
import { externalPlanService } from '../services/externalPlanService';
import { PRE_START_DAYS, firstDayOf } from '../services/preStartWindow';
import { fixedActivityService } from '../services/fixedActivityService';
import { validateExternalPlanImport } from '../sessions/externalPlanValidation';
import type { ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { addDaysToLocalDateString } from '../utils/localDate';
import { coachingSettingsService, effectiveCoachingSettings } from './coachingSettingsService';
import type { CoachWriteContext } from './coachWrite';

export interface EditablePlan {
    /** Content of the next revision: shown dates, with missed sessions laid out again. */
    plan: ExternalTrainingPlanV6;
    /** The plan the editor started from; a publish is refused if it has changed since. */
    base: { active: ActiveExternalPlan; placementUpdatedAt: string | null } | null;
    openedOn: string;
    effectiveFrom: string;
    /** Done or started sessions. They keep their date and cannot be edited. */
    locked: ReadonlySet<string>;
    completed: ReadonlySet<string>;
    /** Missed sessions that were given a new date from `effectiveFrom`. */
    laidOut: readonly string[];
    /** Missed sessions still on a past date: move or remove them, or they are not shown again. */
    leftBehind: readonly string[];
    /** Titles of sessions that had no free day in their week, so they are not in this draft. */
    unplaced: readonly string[];
    /** When a different plan takes over. Publishing this one replaces it on any day both cover. */
    otherPlanFrom: string | null;
}

export type OpenPlanResult = { kind: 'ready'; draft: EditablePlan } | { kind: 'no_plan' } | { kind: 'incomplete' };

export type PublishResult =
    | { kind: 'published'; revision: number }
    | { kind: 'changed' }
    /** They started a session meanwhile. This draft starts tomorrow and keeps that session as it was. */
    | { kind: 'started'; draft: EditablePlan }
    | { kind: 'invalid'; messages: string[] }
    | { kind: 'failed'; isDenied: boolean };

const tomorrow = (today: string): string => addDaysToLocalDateString(today, 1);

function layOut(state: ShiftState, trainingDays: Parameters<typeof planShift>[0]['trainingDays'], startOn: string) {
    // The next revision may grow up to 26 weeks, so the current length is not the limit here.
    // It also takes over from every other revision of this plan, but not from a different plan.
    return planShift({ ...state.input, plan: { ...state.input.plan, weekCount: MAX_PLAN_WEEKS }, nextEffectiveFrom: state.otherPlanFrom, trainingDays, startOn });
}

/** True when both are revisions of one plan: only the newer of the two can be built on. */
export const isSamePlan = (left: ShiftState | null, right: ShiftState | null): boolean =>
    left !== null && right !== null && left.active.plan.planId === right.active.plan.planId;

export async function openPlanForEditing(athleteId: string, today: string, options: { layOutMissed?: boolean; upcoming?: boolean } = {}): Promise<OpenPlanResult> {
    const [current, upcoming, settings] = await Promise.all([
        readShiftState(athleteId, today, { askAboutActivities: false }), readUpcomingState(athleteId, today),
        coachingSettingsService.getState(athleteId)]);
    if (current.kind === 'incomplete' || upcoming.kind === 'incomplete') return { kind: 'incomplete' };
    const now = current.kind === 'ready' ? current.state : null;
    const next = upcoming.kind === 'ready' ? upcoming.state : null;
    const state = next && (options.upcoming || !now || isSamePlan(now, next)) ? next : now;
    if (!state) return { kind: 'no_plan' };
    if (settings.status === 'UNAVAILABLE') return { kind: 'incomplete' };
    const { active } = state;
    // A revision cannot take effect before the one it replaces, which may not have taken effect yet.
    const earliest = state.startedToday ? tomorrow(today) : today;
    const replacedFrom = active.header.supersededFrom ?? active.header.startDate;
    const effectiveFrom = replacedFrom > earliest ? replacedFrom : earliest;
    const result = options.layOutMissed === false ? null : layOut(state, effectiveCoachingSettings(settings).trainingDays, effectiveFrom);
    const moved = new Map(result?.kind === 'shift' ? result.assignments.map(item => [item.sessionId, item]) : []);
    const shown = active.placed.map(item => {
        const next = moved.get(item.session.id);
        return next ? { ...item, date: next.date, status: next.status } : item;
    });
    const stateOf = (id: string) => state.input.evidence.get(id);
    const completed = new Set(shown.filter(item => item.status === 'completed').map(item => item.session.id));
    const locked = new Set([...completed, ...active.placed.map(item => item.session.id)
        .filter(id => stateOf(id) === 'completed' || stateOf(id) === 'started')]);
    const wasOpenBefore = (date: string, status: string) => date < today && (status === 'planned' || status === 'moved');
    const missed = active.placed.filter(item => wasOpenBefore(item.date, item.status) && !locked.has(item.session.id)).map(item => item.session.id);
    const isLaidOut = (id: string) => (moved.get(id)?.date ?? '') >= effectiveFrom;
    const isDropped = (id: string) => moved.get(id)?.status === 'dropped';
    return { kind: 'ready', draft: {
        plan: rebasePlan(active.plan, shown), base: { active, placementUpdatedAt: active.placement?.updatedAt ?? null },
        openedOn: today, effectiveFrom, locked, completed,
        laidOut: missed.filter(isLaidOut), leftBehind: missed.filter(id => !isLaidOut(id) && !isDropped(id)),
        unplaced: active.plan.sessions.filter(session => !active.placed.some(item => item.session.id === session.id)).map(session => session.title),
        otherPlanFrom: state.otherPlanFrom,
    } };
}

/** What will occupy the plan's days from today on, or null when that cannot be read. */
async function readFixedActivities(athleteId: string, today: string, plan: ExternalTrainingPlanV6): Promise<FixedActivity[] | null> {
    const end = planEndDate(plan);
    if (end < today) return [];
    const state = await fixedActivityService.getActivitiesInRangeState(athleteId, today, end);
    return state.status === 'AVAILABLE' ? state.data : state.status === 'MISSING' ? [] : null;
}

/** What the next revision keeps of the athlete's own placement. */
function carriedFrom(base: EditablePlan['base']): CarriedPlacement {
    if (!base) return {};
    const { header, plan, placed, placement } = base.active;
    const saved = new Set(placement?.assignments.map(item => `${item.sessionId}|${item.date}`) ?? []);
    // Shown before the first day only through a saved entry, so the next revision needs one too.
    const isAhead = (id: string, date: string) => date < plan.startDate || (date < firstDayOf(header) && saved.has(`${id}|${date}`));
    return {
        pinned: new Set(placed.filter(item => isAhead(item.session.id, item.date)).map(item => item.session.id)),
        dayOrders: new Map(placement?.assignments.flatMap(item => item.dayOrder === undefined ? [] : [[item.sessionId, item.dayOrder] as const]) ?? []),
    };
}

/**
 * Open sessions the replaced revision shows today or earlier only through a saved move ahead of
 * its first day. A new revision takes those days over, whenever it takes effect.
 */
function aheadSessions({ base, locked }: Pick<EditablePlan, 'base' | 'locked'>, today: string) {
    if (!base) return [];
    const { header, placed, placement } = base.active;
    const saved = new Set(placement?.assignments.map(item => `${item.sessionId}|${item.date}`) ?? []);
    return placed.filter(item => item.date <= today && item.date < firstDayOf(header) && saved.has(`${item.session.id}|${item.date}`)
        && (item.status === 'planned' || item.status === 'moved') && !locked.has(item.session.id));
}

const earliestDateOf = (items: readonly { date: string }[], fallback: string): string =>
    items.reduce((earliest, item) => item.date < earliest ? item.date : earliest, fallback);

/** A plan that does not exist yet. It never takes over a day on which something was started. */
export async function openNewPlan(athleteId: string, today: string, plan: ExternalTrainingPlanV6): Promise<EditablePlan> {
    const started = await readExecutions(athleteId, today, today);
    if (!started) throw new Error('Today’s training could not be read');
    const earliest = started.length > 0 ? tomorrow(today) : today;
    return { plan, base: null, openedOn: today, effectiveFrom: plan.startDate > earliest ? plan.startDate : earliest,
        locked: new Set(), completed: new Set(), laidOut: [], leftBehind: [], unplaced: [], otherPlanFrom: null };
}

type StartSlots = Awaited<ReturnType<typeof openSessionSlots>>;

/** Whether a plan may take over today, with the sessions whose start must block the save. */
async function readToday(athleteId: string, today: string): Promise<{ kind: 'free'; slots: StartSlots } | { kind: 'started' } | { kind: 'unreadable' }> {
    const [started, active] = await Promise.all([
        readExecutions(athleteId, today, today), activeExternalPlanService.getActivePlanState(athleteId, today)]);
    if (!started || (active.status !== 'AVAILABLE' && active.status !== 'MISSING')) return { kind: 'unreadable' };
    if (started.length > 0) return { kind: 'started' };
    return { kind: 'free', slots: active.status === 'AVAILABLE' ? await openSessionSlots(athleteId, active.data, today) : [] };
}

/** What would stop this draft from taking over: today's sessions and those moved ahead. */
async function readStartRisk(athleteId: string, today: string, draft: EditablePlan): ReturnType<typeof readToday> {
    const now = draft.effectiveFrom === today ? await readToday(athleteId, today) : { kind: 'free' as const, slots: [] };
    const ahead = aheadSessions(draft, today);
    if (now.kind !== 'free' || !draft.base || ahead.length === 0) return now;
    const executions = await readExecutions(athleteId, earliestDateOf(ahead, today), today);
    if (!executions) return { kind: 'unreadable' };
    const evidence = executionEvidence(executions, draft.plan.planId);
    if (ahead.some(item => evidence.has(item.session.id))) return { kind: 'started' };
    const ids = new Set(ahead.map(item => item.session.id));
    const slots = (await openSessionSlots(athleteId, draft.base.active, today)).filter(slot => ids.has(slot.sessionId));
    return { kind: 'free', slots: [...now.slots, ...slots] };
}

/** Something was started after the draft was opened: start tomorrow and undo edits to that session. */
async function startTomorrow(athleteId: string, today: string, draft: EditablePlan): Promise<PublishResult> {
    const { base } = draft;
    const next = { ...draft, effectiveFrom: draft.effectiveFrom > tomorrow(today) ? draft.effectiveFrom : tomorrow(today) };
    if (!base) return { kind: 'started', draft: next };
    const executions = await readExecutions(athleteId, earliestDateOf(aheadSessions(draft, today), today), today);
    if (!executions) return { kind: 'failed', isDenied: false };
    const evidence = executionEvidence(executions, draft.plan.planId);
    const isStarted = (id: string) => evidence.has(id) && !draft.locked.has(id);
    const shownDates = new Map(base.active.placed.filter(item => isStarted(item.session.id)).map(item => [item.session.id, item.date]));
    let plan: ExternalTrainingPlanV6;
    try {
        plan = restoreSessions(draft.plan, rebasePlan(base.active.plan, base.active.placed), shownDates);
    } catch (error: unknown) {
        if (error instanceof PlanRebaseError) return { kind: 'invalid', messages: [error.message] };
        throw error;
    }
    return { kind: 'started', draft: {
        ...next,
        plan,
        locked: new Set([...draft.locked, ...evidence.keys()]),
        completed: new Set([...draft.completed, ...[...evidence].filter(([, state]) => state === 'completed').map(([id]) => id)]),
    } };
}

export async function publishPlan(athleteId: string, today: string, draft: EditablePlan, coach: CoachWriteContext): Promise<PublishResult> {
    const { plan, base, effectiveFrom } = draft;
    const checked = validateExternalPlanImport(plan);
    if (!checked.isValid) return { kind: 'invalid', messages: checked.errors.map(error => `${error.field}: ${error.message}`) };
    // Opened before midnight: today's sessions and the effective date no longer hold.
    if (draft.openedOn !== today) return { kind: 'changed' };
    try {
        const fixed = await readFixedActivities(athleteId, today, plan);
        if (!fixed) return { kind: 'failed', isDenied: false };
        const assignments: ExternalPlacementAssignment[] = placementForRevision(plan, draft.completed, fixed, carriedFrom(base));
        const now = await readStartRisk(athleteId, today, draft);
        if (now.kind === 'unreadable') return { kind: 'failed', isDenied: false };
        if (now.kind === 'started') return await startTomorrow(athleteId, today, draft);
        const result = await externalPlanService.import(athleteId, plan, effectiveFrom, {
            coach,
            ...(base ? { expected: { revision: base.active.plan.revision, placementUpdatedAt: base.placementUpdatedAt } } : {}),
            ...(assignments.length > 0 ? { placement: { assignments } } : {}),
            verify: transaction => assertNotStarted(transaction, getDb(), athleteId, now.slots),
        });
        if (result.status === 'AVAILABLE') return { kind: 'published', revision: plan.revision };
        if (result.status === 'INVALID') {
            const isStale = result.issues.some(issue => ['plan-changed', 'revision-not-newer', 'immutable-revision-conflict'].includes(issue.code));
            return isStale ? { kind: 'changed' } : { kind: 'invalid', messages: result.issues.map(issue => issue.code) };
        }
        return { kind: 'failed', isDenied: result.status === 'UNAVAILABLE' && !result.retryable };
    } catch (error: unknown) {
        if (error instanceof SessionStartedError) return await startTomorrow(athleteId, today, draft);
        throw error;
    }
}

type ImportResult = Awaited<ReturnType<typeof externalPlanService.import>>;
export type PastedPlanResult =
    | { kind: 'result'; result: ImportResult }
    | { kind: 'started'; effectiveFrom: string }
    /** A session moved ahead of the current plan's start is started: pasted JSON would take its day away. */
    | { kind: 'ahead_started' };

/**
 * The sessions a new version of `planId` would take off the days they were moved to ahead of the
 * plan's start. Read from those days, not from whoever governs today: a session can be started
 * from an earlier day's card. Another plan takes no such day, because it begins later.
 */
async function readAheadStart(athleteId: string, today: string, planId: string): Promise<{ kind: 'free'; slots: StartSlots } | { kind: 'started' } | { kind: 'unreadable' }> {
    const from = addDaysToLocalDateString(today, -PRE_START_DAYS);
    const [executions, states] = await Promise.all([
        readExecutions(athleteId, today, today), activeExternalPlanService.getActivePlanStatesInRange(athleteId, from, today)]);
    if (!executions || states.some(state => state.status !== 'AVAILABLE' && state.status !== 'MISSING')) return { kind: 'unreadable' };
    const ahead = states.flatMap((state, offset) => {
        const date = addDaysToLocalDateString(from, offset);
        if (state.status !== 'AVAILABLE' || state.data.plan.planId !== planId || date >= firstDayOf(state.data.header)) return [];
        return [{ ...state.data, placed: state.data.placed.filter(item => item.date === date) }];
    });
    const evidence = executionEvidence(executions, planId);
    if (ahead.some(active => active.placed.some(item => evidence.has(item.session.id)))) return { kind: 'started' };
    const slots = await Promise.all(ahead.map(active => openSessionSlots(athleteId, active, today)));
    // Any start from now on is recorded today. One from an earlier day is history and blocks nothing.
    return { kind: 'free', slots: slots.flat().filter(slot => slot.date === today) };
}

const planIdOf = (plan: unknown): string | null =>
    typeof plan === 'object' && plan !== null && 'planId' in plan && typeof plan.planId === 'string' ? plan.planId : null;

/** What a pasted version of the plan must not take over: today, and sessions moved ahead of it. */
async function readPasteRisk(athleteId: string, today: string, plan: unknown, takesToday: boolean): ReturnType<typeof readToday> {
    const now = takesToday ? await readToday(athleteId, today) : { kind: 'free' as const, slots: [] };
    const planId = planIdOf(plan);
    if (now.kind !== 'free' || !planId) return now;
    const ahead = await readAheadStart(athleteId, today, planId);
    return ahead.kind === 'free' ? { kind: 'free', slots: [...now.slots, ...ahead.slots] } : ahead;
}

/** Stores pasted JSON for an athlete. It never replaces a day on which they have started something. */
export async function importPastedPlan(athleteId: string, today: string, plan: unknown, effectiveFrom: string, coach: CoachWriteContext): Promise<PastedPlanResult> {
    const unreadable = (operation: string): PastedPlanResult =>
        ({ kind: 'result', result: { status: 'UNAVAILABLE', operation, retryable: true } });
    const takesToday = effectiveFrom <= today;
    // A later date cannot be offered for a session held ahead of its plan: every one would take its day.
    const blocked: PastedPlanResult = takesToday ? { kind: 'started', effectiveFrom: tomorrow(today) } : { kind: 'ahead_started' };
    const now = await readPasteRisk(athleteId, today, plan, takesToday);
    if (now.kind === 'unreadable') return unreadable('read today’s training and plan');
    if (now.kind === 'started') return blocked;
    try {
        return { kind: 'result', result: await externalPlanService.import(athleteId, plan, effectiveFrom, {
            coach, verify: transaction => assertNotStarted(transaction, getDb(), athleteId, now.slots) }) };
    } catch (error: unknown) {
        if (error instanceof SessionStartedError) return blocked;
        throw error;
    }
}
