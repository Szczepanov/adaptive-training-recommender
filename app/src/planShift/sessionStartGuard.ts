/**
 * Keeps a placement change and a session start from both succeeding, on any device (ADR-0055).
 * Each transaction reads a document the other writes, so whichever commits second sees the first:
 * a move reads the start's slot lock; a start reads the plan's overlay and metadata.
 */
import { doc, type DocumentData, type Firestore, type Transaction } from 'firebase/firestore';
import { validateExternalPlanPlacement } from '../engine/validation';
import type { SessionSourceRef } from '../sessions/models';
import { addDaysToLocalDateString } from '../utils/localDate';
import { SessionMovedError, SessionStartedError } from './errors';
import { currentPlacementMeta } from './placementMeta';

/** The `session_execution_locks` id `startExecution` claims for an occurrence on a date. */
export const occurrenceSlotKey = (date: string, occurrenceId: string): string => `occ_${date}_${encodeURIComponent(occurrenceId)}`;

export interface StartSlot {
    sessionId: string;
    date: string;
    occurrenceId: string;
}

/** Rejects a move when any of these sessions has been started. A lock left behind by a deleted
 *  execution points at nothing and does not count. */
export async function assertNotStarted(transaction: Transaction, db: Firestore, userId: string, slots: readonly StartSlot[]): Promise<void> {
    await Promise.all(slots.map(async slot => {
        const lock = await transaction.get(doc(db, 'users', userId, 'session_execution_locks', occurrenceSlotKey(slot.date, slot.occurrenceId)));
        const executionId: unknown = lock.exists() ? lock.data().executionId : undefined;
        if (typeof executionId !== 'string' || !executionId) return;
        const execution = await transaction.get(doc(db, 'users', userId, 'session_executions', executionId));
        if (execution.exists()) throw new SessionStartedError(slot.sessionId);
    }));
}

/** Keeps a start fast: older revisions than these have long been replaced themselves. */
const MAX_REVISIONS_BETWEEN = 10;

/**
 * True when a newer revision of the plan already governs `date`, so this one is out of date.
 * Mirrors `resolveActivePlanState`: a newer revision whose own weeks do not include the date, or
 * that took effect earlier than this one, leaves this one in charge.
 */
async function isReplaced(transaction: Transaction, db: Firestore, userId: string,
    { planId, revision }: { planId: string; revision: number }, date: string): Promise<boolean> {
    const plan = ['users', userId, 'external_plans', planId] as const;
    const [header, own] = await Promise.all([
        transaction.get(doc(db, ...plan)),
        transaction.get(doc(db, ...plan, 'activations', String(revision))),
    ]);
    const ownFrom: string = own.exists() ? own.data().effectiveFrom : '';
    const isInEffect = (from: unknown): boolean => typeof from === 'string' && from <= date && from >= ownFrom;
    const covers = ({ startDate, weekCount }: DocumentData): boolean => startDate <= date
        && date <= addDaysToLocalDateString(startDate, weekCount * 7 - 1);
    const latest = header.data();
    if (!latest || latest.revision <= revision) return false;
    // A date before this revision's first day is only ever reached by a moved session, and only
    // the newest revision may show one there (`preStartPlan.ts`).
    const ownContent = await transaction.get(doc(db, ...plan, 'revisions', String(revision)));
    if (ownContent.exists() && (date < ownContent.data().startDate || date < ownFrom)) return true;
    if (isInEffect(latest.supersededFrom ?? latest.startDate) && covers(latest)) return true;
    // The newest revision may start later, while one between the two governs this date.
    const between = Array.from({ length: latest.revision - revision - 1 }, (_, index) => revision + 1 + index).slice(-MAX_REVISIONS_BETWEEN);
    const inCharge = await Promise.all(between.map(async number => {
        const activation = await transaction.get(doc(db, ...plan, 'activations', String(number)));
        if (!activation.exists() || !isInEffect(activation.data().effectiveFrom)) return false;
        const content = await transaction.get(doc(db, ...plan, 'revisions', String(number)));
        return content.exists() && covers(content.data());
    }));
    return inCharge.includes(true);
}

/**
 * Rejects starting a plan session from a revision that has been replaced, or on a date it has
 * been moved away from. Moves are checked only when the overlay has current metadata, so an
 * athlete's own moves, without coaching or automatic shift, behave as before. A session opened
 * before midnight keeps its occurrence's date and may still start.
 */
export async function assertStillPlanned(transaction: Transaction, db: Firestore, userId: string,
    start: { source: SessionSourceRef; date: string; occurrenceId?: string }): Promise<void> {
    const { source } = start;
    if (source.kind !== 'external_plan') return;
    const occurrence = start.occurrenceId
        ? await transaction.get(doc(db, 'users', userId, 'session_occurrences', start.occurrenceId)) : null;
    const openedFor: unknown = occurrence?.exists() ? occurrence.data().date : undefined;
    if (await isReplaced(transaction, db, userId, source, typeof openedFor === 'string' ? openedFor : start.date)) throw new SessionMovedError();
    const revision = ['users', userId, 'external_plans', source.planId, 'revisions', String(source.revision)] as const;
    const [overlaySnapshot, metaSnapshot] = await Promise.all([
        transaction.get(doc(db, ...revision, 'placement', 'current')),
        transaction.get(doc(db, ...revision, 'placement_meta', 'current')),
    ]);
    if (!overlaySnapshot.exists() || !metaSnapshot.exists()) return;
    const overlay = validateExternalPlanPlacement(overlaySnapshot.data()).data ?? null;
    if (!currentPlacementMeta(metaSnapshot.data(), overlay)) return;
    const assignment = overlay?.assignments.find(item => item.sessionId === source.sessionId);
    if (!assignment) return;
    if (assignment.status === 'dropped' || assignment.status === 'superseded') throw new SessionMovedError();
    if (assignment.date === start.date || assignment.date === openedFor) return;
    throw new SessionMovedError();
}
