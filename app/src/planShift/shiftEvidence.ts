/**
 * What the athlete has already started or done, for the automatic shift. Read from the server:
 * a stale cache would make a finished session look missed. Any incomplete read means "unknown",
 * and then nothing moves.
 */
import { collection, getDocsFromServer, orderBy, query, where } from 'firebase/firestore';
import { getDb } from '../firebase';
import { normalizeModality } from '../derived/training/performedTrainingFacts';
import type { PlacedSession } from '../engine/externalPlacement';
import { parseSessionExecutionDocument } from '../persistence/parsers/sessionExecution';
import { parseNormalizedGarminActivity } from '../persistence/parsers/trainingHistory';
import type { SessionExecution } from '../sessions/models';
import { isProviderActivityRef, isStructuredExecutionRef } from '../training-occurrence/models';
import { performedTrainingOccurrenceRepository } from '../training-occurrence/repository';
import type { ShiftEvidence } from './planShift';

function inDateRange(userId: string, name: string, from: string, through: string) {
    return query(collection(getDb(), 'users', userId, name), where('date', '>=', from), where('date', '<=', through), orderBy('date', 'asc'));
}

/** Every execution in the range, or null when one cannot be read. */
export async function readExecutions(userId: string, from: string, through: string): Promise<SessionExecution[] | null> {
    const snapshot = await getDocsFromServer(inDateRange(userId, 'session_executions', from, through));
    const executions: SessionExecution[] = [];
    for (const item of snapshot.docs) {
        const parsed = parseSessionExecutionDocument(item.data(), item.ref.path);
        if (parsed.status !== 'AVAILABLE' || parsed.data.executionId !== item.id) return null;
        executions.push(parsed.data);
    }
    return executions;
}

/** Started or completed sessions of a plan, whichever revision the execution was recorded under. */
export function executionEvidence(executions: readonly SessionExecution[], planId: string): Map<string, ShiftEvidence> {
    const evidence = new Map<string, ShiftEvidence>();
    for (const { sessionSource, state } of executions) {
        if (sessionSource.kind !== 'external_plan' || sessionSource.planId !== planId) continue;
        if (state === 'completed' || !evidence.has(sessionSource.sessionId)) {
            evidence.set(sessionSource.sessionId, state === 'completed' ? 'completed' : 'started');
        }
    }
    return evidence;
}

/**
 * Missed sessions whose date has an activity of the same kind that no session in the app
 * explains. The athlete may have trained without the app, so they are asked. Null: unreadable.
 */
export async function unexplainedSessions(userId: string, missed: readonly PlacedSession[]): Promise<string[] | null> {
    const dates = missed.map(item => item.date).sort();
    const [from, through] = [dates[0], dates[dates.length - 1]];
    if (!from || !through) return [];
    const [activities, occurrences] = await Promise.all([
        getDocsFromServer(inDateRange(userId, 'activities', from, through)),
        performedTrainingOccurrenceRepository.queryActiveInDateWindow(userId, from, through),
    ]);
    const explained = new Set(occurrences.filter(item => item.sourceRefs.some(isStructuredExecutionRef))
        .flatMap(item => item.sourceRefs.filter(isProviderActivityRef).map(ref => ref.activityId)));
    const unlinked = new Set<string>();
    for (const item of activities.docs) {
        const parsed = parseNormalizedGarminActivity(item.data(), item.ref.path, item.id);
        if (parsed.status !== 'AVAILABLE') return null;
        const kind = normalizeModality(parsed.data.type);
        if (kind !== 'Unknown' && !explained.has(parsed.data.activityId)) unlinked.add(`${parsed.data.date}:${kind}`);
    }
    return missed.filter(item => unlinked.has(`${item.date}:${normalizeModality(item.session.gating.modality)}`))
        .map(item => item.session.id);
}
