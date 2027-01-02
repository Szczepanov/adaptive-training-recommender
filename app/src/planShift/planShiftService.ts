/**
 * Runs, undoes and restarts the automatic shift (ADR-0055). `planShift.ts` decides; this reads
 * the evidence and saves. Nothing moves when a read is incomplete, and a session that has been
 * started is never moved, on any device.
 */
import type { Transaction } from 'firebase/firestore';
import type { CoachWriteContext } from '../coaching/coachWrite';
import { coachingSettingsService, effectiveCoachingSettings } from '../coaching/coachingSettingsService';
import { occupiesDate, resolvePlacement } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalTrainingPlan, ExternalWeekday } from '../engine/models';
import { getDb } from '../firebase';
import type { PlacementEvent } from '../ledger/placementHistory';
import type { ActiveExternalPlan } from '../services/activeExternalPlanService';
import { externalPlanService, type PlacementSaveOptions } from '../services/externalPlanService';
import { deterministicExternalPlanOccurrenceId, sessionOccurrenceService } from '../services/sessionOccurrenceService';
import { isExternalPlanOccurrence } from '../sessions/models';
import { getDayDiff } from '../utils/localDate';
import { annotateDayOrder, sortDaySessions, type DayOrderedSession } from './dayOrder';
import { PlacementChangedError, SessionStartedError } from './errors';
import { replaySetBy, type PlacementMeta } from './placementMeta';
import { LONG_GAP_DAYS, type ShiftPauseReason } from './planShift';
import { assertNotStarted, type StartSlot } from './sessionStartGuard';
import { decideShift, readShiftState, type ShiftState } from './shiftState';

const MAX_ATTEMPTS = 3;

export type ShiftOutcome =
    /** Automatic shift is off, there is no plan, or nothing was missed. */
    | { kind: 'none' }
    /** A read was incomplete or the plan kept changing. Nothing moved; try again later. */
    | { kind: 'not_checked' }
    | { kind: 'confirm'; sessions: { sessionId: string; title: string; date: string }[] }
    | { kind: 'paused'; reason: ShiftPauseReason; missedSince: string }
    | { kind: 'shifted' };

/** A session the last shift treated as missed, for the "I did it" choice. */
export interface ShiftedSession { sessionId: string; title: string; date: string }
export interface ShiftNotice { id: string; missed: ShiftedSession[] }

type Revision = Pick<ActiveExternalPlan, 'plan' | 'header'>;

/** Where a start of these sessions would be recorded: on the date shown or, after midnight, today. */
async function startSlots(userId: string, { plan, header }: Revision, today: string,
    sessions: readonly { sessionId: string; date: string }[]): Promise<StartSlot[]> {
    if (sessions.length === 0) return [];
    const from = sessions.reduce((first, item) => item.date < first ? item.date : first, today);
    const found = await sessionOccurrenceService.getOccurrencesInRangeState(userId, from, today);
    if (found.status !== 'AVAILABLE') throw new Error('Could not check whether these sessions were started');
    const slots = await Promise.all(sessions.map(async ({ sessionId, date }) => {
        const expected = await deterministicExternalPlanOccurrenceId(date, {
            planId: plan.planId, revision: plan.revision, sessionId, contentHash: header.contentHash });
        const known = found.data.filter(isExternalPlanOccurrence)
            .filter(item => item.externalPlanRef.planId === plan.planId && item.externalPlanRef.sessionId === sessionId)
            .map(item => item.occurrenceId);
        return [...new Set([expected, ...known])].flatMap(occurrenceId =>
            [...new Set([date, today])].map(day => ({ sessionId, date: day, occurrenceId })));
    }));
    return slots.flat();
}

/** Start slots of every session still open today or earlier, for a change that replaces them all. */
export function openSessionSlots(userId: string, active: ActiveExternalPlan, today: string): Promise<StartSlot[]> {
    return startSlots(userId, active, today, active.placed
        .filter(item => item.date <= today && (item.status === 'planned' || item.status === 'moved'))
        .map(item => ({ sessionId: item.session.id, date: item.date })));
}

/**
 * Today's open sessions whose place in the day a change alters: one of them swaps with another,
 * or something is put ahead of it. Sessions leaving the day do not count as a move of the rest.
 */
function reorderedToday(before: readonly DayOrderedSession[], after: readonly DayOrderedSession[], today: string) {
    const dayOf = (items: readonly DayOrderedSession[]) =>
        sortDaySessions(items.filter(item => item.date === today && occupiesDate(item.status)));
    const [was, will] = [dayOf(before), dayOf(after)];
    const staying = new Set(will.map(item => item.session.id));
    return was.filter((item, index) => {
        const position = will.findIndex(other => other.session.id === item.session.id);
        if (position < 0 || (item.status !== 'planned' && item.status !== 'moved')) return false;
        const ahead = new Set(was.slice(0, index).map(other => other.session.id).filter(id => staying.has(id)));
        const aheadNow = will.slice(0, position).map(other => other.session.id);
        return aheadNow.length !== ahead.size || aheadNow.some(id => !ahead.has(id));
    });
}

/**
 * Refuses a save that takes a started session off today or an earlier date, or moves it within today. The new dates are
 * resolved as the plan will show them, because an undo also releases sessions without an entry.
 */
export async function movedSessionGuard(userId: string, active: ActiveExternalPlan, today: string,
    next: readonly ExternalPlacementAssignment[]): Promise<(transaction: Transaction) => Promise<void>> {
    const overlay = { userId, planId: active.plan.planId, revision: active.plan.revision, assignments: [...next], updatedAt: '' };
    const resolved = resolvePlacement(active.plan as ExternalTrainingPlan, overlay, { fixedActivities: active.fixedActivities });
    const placed = annotateDayOrder(resolved, active.plan, overlay);
    const after = new Map(placed.map(item => [item.session.id, item]));
    const leaving = active.placed.filter(item => {
        const target = after.get(item.session.id);
        return item.date <= today && (item.status === 'planned' || item.status === 'moved')
            && (target?.date !== item.date || target.status === 'dropped');
    });
    const affected = [...new Set([...leaving, ...reorderedToday(active.placed, placed, today)])];
    const slots = await startSlots(userId, active, today, affected.map(item => ({ sessionId: item.session.id, date: item.date })));
    return transaction => assertNotStarted(transaction, getDb(), userId, slots);
}

async function saveDates(userId: string, active: ActiveExternalPlan, today: string, assignments: ExternalPlacementAssignment[],
    options: Pick<PlacementSaveOptions, 'origin' | 'coach' | 'autoShift' | 'setBy'>): Promise<void> {
    const verify = await movedSessionGuard(userId, active, today, assignments);
    await externalPlanService.savePlacement(userId, { planId: active.plan.planId, revision: active.plan.revision, assignments }, {},
        { ...options, expectedUpdatedAt: active.placement?.updatedAt ?? null, verify });
}

const isRace = (error: unknown): boolean => error instanceof PlacementChangedError || error instanceof SessionStartedError;

interface ShiftRequest {
    userId: string;
    today: string;
    trainingDays: readonly ExternalWeekday[];
    /** `missedAnswerKey`s the athlete answered "no" to, although an activity exists on the date. */
    notDone?: ReadonlySet<string>;
    startOn?: string;
    writer: (missedSince: string) => Pick<PlacementSaveOptions, 'origin' | 'coach' | 'autoShift'>;
}

const titleOf = (active: ActiveExternalPlan, sessionId: string): string =>
    active.plan.sessions.find(item => item.id === sessionId)?.title ?? 'this session';

/** Reads, decides and saves; starts over when the plan or a session changed meanwhile. */
async function applyShift(request: ShiftRequest): Promise<ShiftOutcome> {
    const { userId, today } = request;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const read = await readShiftState(userId, today, { notDone: request.notDone });
        if (read.kind === 'no_plan') return { kind: 'none' };
        if (read.kind === 'incomplete') return { kind: 'not_checked' };
        const { state } = read;
        const result = decideShift(state, request.trainingDays, request.startOn);
        if (result.kind === 'confirm') {
            return { kind: 'confirm', sessions: result.sessions.map(item => ({ ...item, title: titleOf(state.active, item.sessionId) })) };
        }
        if (result.kind !== 'shift') return result;
        try {
            await saveDates(userId, state.active, today, result.assignments, request.writer(result.missedSince));
            return { kind: 'shifted' };
        } catch (error: unknown) {
            if (!isRace(error)) throw error;
        }
    }
    return { kind: 'not_checked' };
}

async function run(userId: string, today: string, notDone?: ReadonlySet<string>): Promise<ShiftOutcome> {
    const settings = await coachingSettingsService.getState(userId);
    if (settings.status === 'UNAVAILABLE') return { kind: 'not_checked' };
    const { autoShiftEnabled, trainingDays } = effectiveCoachingSettings(settings);
    if (!autoShiftEnabled) return { kind: 'none' };
    return applyShift({ userId, today, trainingDays, notDone,
        writer: missedSince => ({ origin: 'auto_shift', autoShift: { missedSince, shiftedOn: today } }) });
}

/** Lays the missed sessions, and the ones after them, out again from a chosen date. */
async function restartPlan(userId: string, today: string, startOn: string,
    options: { coach?: CoachWriteContext; notDone?: ReadonlySet<string> } = {}): Promise<ShiftOutcome> {
    const settings = await coachingSettingsService.getState(userId);
    if (settings.status === 'UNAVAILABLE') return { kind: 'not_checked' };
    const { trainingDays } = effectiveCoachingSettings(settings);
    return applyShift({ userId, today, startOn: startOn < today ? today : startOn, trainingDays, notDone: options.notDone,
        writer: () => (options.coach ? { coach: options.coach } : {}) });
}

/** Replaces a session's entry; its position on the day survives while the date does. */
function withAssignment(assignments: readonly ExternalPlacementAssignment[], next: ExternalPlacementAssignment): ExternalPlacementAssignment[] {
    const previous = assignments.find(item => item.sessionId === next.sessionId);
    const dayOrder = previous?.date === next.date ? previous.dayOrder : undefined;
    return [...assignments.filter(item => item !== previous), dayOrder === undefined ? next : { ...next, dayOrder }];
}

/** Records that a session was done on its planned date without being logged in the app. */
async function markDone(userId: string, today: string, sessionId: string, date: string, coach?: CoachWriteContext): Promise<void> {
    const read = await readShiftState(userId, today, { askAboutActivities: false });
    if (read.kind !== 'ready') throw new Error('The plan could not be read');
    const { active } = read.state;
    await saveDates(userId, active, today, withAssignment(active.placement?.assignments ?? [], { sessionId, date, status: 'completed' }),
        coach ? { coach } : {});
}

/** Sessions the shift moved or dropped because their date had passed. */
function missedInShift(event: PlacementEvent, shiftedOn: string): { sessionId: string; date: string }[] {
    const before = new Map(event.previous.map(item => [item.sessionId, item]));
    return event.assignments.flatMap(item => {
        const previous = before.get(item.sessionId);
        const isChanged = previous?.date !== item.date || previous?.status !== item.status;
        if (!isChanged) return [];
        if (item.status === 'dropped') return [{ sessionId: item.sessionId, date: item.date }];
        return item.status === 'moved' && item.movedFrom && item.movedFrom < shiftedOn ? [{ sessionId: item.sessionId, date: item.movedFrom }] : [];
    });
}

async function shiftEvent(userId: string, meta: PlacementMeta): Promise<PlacementEvent | null> {
    if (!meta.autoShift) return null;
    const event = await externalPlanService.getPlacementEvent(userId, meta.planId, meta.revision, meta.autoShift.eventId);
    return event?.origin === 'auto_shift' ? event : null;
}

/** What the last shift did, while it is still what decides the dates and recent enough to matter. */
async function getShiftNotice(userId: string, active: ActiveExternalPlan, today: string): Promise<ShiftNotice | null> {
    const meta = active.placement ? await externalPlanService.getPlacementMeta(userId, active.placement) : null;
    if (!meta?.autoShift || getDayDiff(today, meta.autoShift.shiftedOn) >= LONG_GAP_DAYS) return null;
    const event = await shiftEvent(userId, meta);
    const missed = event ? missedInShift(event, meta.autoShift.shiftedOn) : [];
    return missed.length > 0 ? { id: meta.autoShift.eventId, missed: missed.map(item => ({ ...item, title: titleOf(active, item.sessionId) })) } : null;
}

/**
 * "I did it": puts back the dates from before the shift, marks the chosen sessions completed on
 * their original dates, and shifts again for anything still missed.
 */
async function undoShift(userId: string, today: string, doneSessionIds: readonly string[], notDone?: ReadonlySet<string>): Promise<ShiftOutcome> {
    const read = await readShiftState(userId, today, { askAboutActivities: false });
    if (read.kind !== 'ready') return { kind: 'not_checked' };
    const { active, meta }: ShiftState = read.state;
    const event = meta ? await shiftEvent(userId, meta) : null;
    if (!meta?.autoShift || !event) throw new PlacementChangedError();
    const missed = missedInShift(event, meta.autoShift.shiftedOn).filter(item => doneSessionIds.includes(item.sessionId));
    if (missed.length === 0) throw new Error('Choose the session you did');
    const restored = missed.reduce<ExternalPlacementAssignment[]>(
        (assignments, item) => withAssignment(assignments, { ...item, status: 'completed' }), [...event.previous]);
    const history = await externalPlanService.getPlacementHistoryState(userId, meta.planId, meta.revision);
    if (history.status !== 'AVAILABLE') return { kind: 'not_checked' };
    const setBy = replaySetBy([...history.data, { recordedAt: `${meta.placementUpdatedAt}~undo`, previous: event.assignments, assignments: restored }]);
    await saveDates(userId, active, today, restored, { setBy });
    // The answer is saved. A failed second check is not a failed undo: the next one picks it up.
    const again = await run(userId, today, notDone).catch((): ShiftOutcome => ({ kind: 'not_checked' }));
    return again.kind === 'none' || again.kind === 'not_checked' ? { kind: 'shifted' } : again;
}

export const planShiftService = { run, restartPlan, undoShift, markDone, getShiftNotice };
