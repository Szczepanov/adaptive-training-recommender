import { doc, serverTimestamp, type Firestore, type Transaction, type WriteBatch } from 'firebase/firestore';
import { getDb } from '../firebase';
import { COACH_SUMMARY_MAX_LENGTH, type CoachChangeArea } from './models';

/**
 * Attribution for one coach action (ADR-0055). The rules accept a coach write only when the
 * same commit creates `coach_changes/{changeId}` and points the grant at it. `changeId` is
 * fixed per user action: an SDK retry reuses it, and a resend after a commit that did land is
 * denied instead of applied twice.
 */
export interface CoachWriteContext {
    readonly coachUid: string;
    readonly area: CoachChangeArea;
    readonly summary: string;
    readonly changeId: string;
}

export function createCoachWriteContext(coachUid: string, area: CoachChangeArea, summary: string): CoachWriteContext {
    const trimmed = summary.trim().slice(0, COACH_SUMMARY_MAX_LENGTH);
    if (!coachUid || !trimmed) throw new Error('A coach change needs a coach and a summary');
    return { coachUid, area, summary: trimmed, changeId: crypto.randomUUID() };
}

/** Stages the change record and the grant pointer. Call after every read of a transaction. */
export function stageCoachChange(writer: Transaction | WriteBatch, athleteId: string, context: CoachWriteContext, db: Firestore = getDb()): void {
    if (athleteId === context.coachUid) throw new Error('A coach change cannot target the coach’s own account');
    const target = writer as WriteBatch;
    target.set(doc(db, 'users', athleteId, 'coach_changes', context.changeId), {
        userId: athleteId,
        coachUid: context.coachUid,
        area: context.area,
        summary: context.summary,
        createdAt: serverTimestamp(),
    });
    target.update(doc(db, 'users', athleteId, 'coach_grants', context.coachUid), { lastChangeId: context.changeId });
}
