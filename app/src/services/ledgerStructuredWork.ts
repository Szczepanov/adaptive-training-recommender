/**
 * Projects a performed occurrence's structured executions into the ledger export's structural
 * occurrence input: entry summary, executed definitions, validated set counts (Phase 2b) and the
 * structured execution ids the builder links session responses through.
 */
import type { OccurrenceInput, SetCountInput } from '../ledger/export/inputs';
import type { LedgerState } from '../ledger/export/schema';
import type { NormalizedExecutionRecord } from '../sessions/legacyStrengthAdapter';
import type { SessionDefinition } from '../sessions/models';
import { resolveSessionDefinition } from '../sessions/sessionDefinitionResolver';
import { buildSessionLevelChoices, buildStructuredStepDetails } from '../training-occurrence/structuredSetDetail';
import type { StructuredEntriesRead } from '../training-occurrence/completedWorkoutJsonExport';
import { plainExerciseLines } from '../training-occurrence/completedWorkoutMarkdown';
import { prescriptionContexts } from '../training-occurrence/prescriptionContext';
import { readDiaryOutbox } from './diaryOutbox';
import { performedSetCounts, plannedSetCount } from './ledgerSetCounts';

type StructuredWork = Pick<OccurrenceInput, 'executedDefinitions' | 'structuredEntries' | 'structuredExecutionIds' | 'setCounts' | 'exerciseSets'>;
type Resolved = { definition: SessionDefinition } | { state: LedgerState };

const absentCount = (state: LedgerState): SetCountInput => ({ value: null, state });

/** The pinned definition (prescription hash, else the source's own definition), or why it is unreadable. */
export async function resolvePinned(userId: string, row: NormalizedExecutionRecord): Promise<Resolved> {
    // A reduced run without its pinned prescription would fall back to the authored definition,
    // which is not what was prescribed.
    if (row.execution.executedDefinition === 'reduced' && !row.execution.prescriptionHash) return { state: 'unavailable' };
    try {
        const result = await resolveSessionDefinition(userId, row.execution.sessionSource, row.execution.prescriptionHash);
        if (result.status === 'AVAILABLE') return { definition: result.data };
        return { state: result.status === 'MISSING' ? 'missing' : result.status === 'INVALID' ? 'invalid' : 'unavailable' };
    } catch {
        return { state: 'unavailable' };
    }
}

function entrySummary(rows: readonly NormalizedExecutionRecord[]): StructuredWork['structuredEntries'] {
    const entries = rows.flatMap(row => row.entries).filter(entry => entry.payload.kind !== 'choice' && !entry.deletedAt);
    const exercises = entries.map(entry => (entry.exerciseRef?.kind === 'catalog' ? entry.exerciseRef.exerciseId : entry.exerciseRef?.name) ?? entry.stepId);
    return { exerciseCount: new Set(exercises.filter(Boolean)).size, setCount: entries.length };
}

/**
 * One prescription is one denominator. Several structured runs on one occurrence (an abandoned
 * run and a re-run) are unresolved, as in `canonicalBroadHistory.ts`, so planned is unavailable
 * rather than a sum of prescriptions; their performed sets still add up.
 */
function plannedFor(resolved: readonly Resolved[]): SetCountInput {
    if (resolved.length !== 1) return absentCount('unavailable');
    const [only] = resolved;
    return 'definition' in only ? { value: plannedSetCount(only.definition) } : absentCount(only.state);
}

/** A rejected diary write never reached the stored log (as in the session report). */
function entriesReadOf(userId: string, executionId: string): StructuredEntriesRead {
    const outbox = readDiaryOutbox(userId, executionId);
    if (outbox.status === 'unreadable') return { status: 'unknown', reason: 'diary_outbox_unreadable' };
    if (outbox.status === 'read' && outbox.failed > 0) {
        return { status: 'unknown', reason: 'diary_writes_failed', failedWrites: outbox.failed };
    }
    return { status: 'complete' };
}

/** One block per run, as the session report writes it; any unreadable prescription withholds all. */
function exerciseSetsFor(
    userId: string, rows: readonly NormalizedExecutionRecord[], resolved: readonly Resolved[],
): StructuredWork['exerciseSets'] {
    const lines: string[] = [];
    for (const [i, { execution, entries }] of rows.entries()) {
        const item = resolved[i];
        if (!('definition' in item)) return { value: null, state: item.state };
        if (rows.length > 1 || execution.state !== 'completed') {
            lines.push(`Run ${i + 1} of ${rows.length} (${execution.state ?? 'state unknown'})`);
        }
        lines.push(...plainExerciseLines(
            buildStructuredStepDetails(item.definition, entries, []),
            buildSessionLevelChoices(item.definition, entries),
            { entries: entriesReadOf(userId, execution.executionId), contexts: prescriptionContexts(item.definition) },
        ));
    }
    return { value: lines };
}

/** A stored definition that cannot be processed degrades its own value, not the export. */
function guarded<T>(build: () => T, fallback: T): T {
    try {
        return build();
    } catch {
        return fallback;
    }
}

/** One pinned-definition read per execution, shared by set counts and choice overrides. */
export function pinnedResolver(userId: string): (row: NormalizedExecutionRecord) => Promise<Resolved> {
    const cache = new Map<string, Promise<Resolved>>();
    return row => {
        const key = row.execution.executionId;
        const cached = cache.get(key);
        if (cached) return cached;
        const pending = resolvePinned(userId, row);
        cache.set(key, pending);
        return pending;
    };
}

export async function projectStructuredWork(
    userId: string,
    sourceRefs: readonly { kind: string; executionId?: string }[],
    executions: ReadonlyMap<string, NormalizedExecutionRecord>,
    executionsReadable: boolean,
    resolve: (row: NormalizedExecutionRecord) => Promise<Resolved> = row => resolvePinned(userId, row),
    withDetail = true,
): Promise<StructuredWork> {
    const ids = sourceRefs.flatMap(ref => (ref.kind === 'structured_execution' && ref.executionId ? [ref.executionId] : []));
    if (ids.length === 0) return { structuredExecutionIds: [] };
    const linked = ids.map(id => executions.get(id));
    // An invalid execution document is absent from the map; invalid entries are counted on their row.
    if (!executionsReadable || linked.some(row => !row || row.invalidEntries)) {
        const unavailable = absentCount('unavailable');
        return {
            structuredExecutionIds: ids,
            setCounts: { planned: unavailable, work: unavailable, warmup: unavailable },
            ...(withDetail ? { exerciseSets: { value: null, state: 'unavailable' as const } } : {}),
        };
    }
    const rows = linked as NormalizedExecutionRecord[];
    const resolved = await Promise.all(rows.map(resolve));
    const definitions = resolved.map(item => ('definition' in item ? item.definition : null));
    const invalid = absentCount('invalid');
    const counts = guarded(() => performedSetCounts(rows.map((row, i) => ({ entries: row.entries, definition: definitions[i] }))), null);
    return {
        structuredExecutionIds: ids,
        executedDefinitions: rows.map(row => ({ executionId: row.execution.executionId, executedDefinition: row.execution.executedDefinition ?? 'unknown' })),
        structuredEntries: entrySummary(rows),
        setCounts: {
            planned: guarded(() => plannedFor(resolved), invalid),
            work: counts ? { value: counts.work } : invalid,
            warmup: counts ? { value: counts.warmup } : invalid,
        },
        ...(withDetail ? {
            exerciseSets: guarded(() => exerciseSetsFor(userId, rows, resolved), { value: null, state: 'invalid' }),
        } : {}),
    };
}
