/** Per-purpose bounds on the performed exercise-set lines (`PURPOSE_BOUNDS`). */
import type { BuildContext } from './buildContext.ts';
import type { OccurrenceInput } from './inputs.ts';
import { fact } from './ledgerValue.ts';
import type { LedgerValue } from './schema.ts';
import { inBounds, windowBounds } from './window.ts';

type DateOf = (row: OccurrenceInput) => string | null;
interface Base { source: string; observedOn?: string }

const codeUnitCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The newest occurrences with detail, by date then id. */
function detailedIds(rows: readonly OccurrenceInput[], dateOf: DateOf, context: BuildContext): ReadonlySet<string> {
    const bounds = windowBounds(context.window);
    return new Set(rows
        .filter(row => row.status !== 'merged' && row.exerciseSets?.value && inBounds(dateOf(row), bounds))
        .sort((a, b) => codeUnitCompare(dateOf(b) ?? '', dateOf(a) ?? '')
            || codeUnitCompare(b.performedOccurrenceId, a.performedOccurrenceId))
        .slice(0, context.bounds.detailOccurrenceCap)
        .map(row => row.performedOccurrenceId));
}

function capLines(lines: readonly string[], cap: number): string[] {
    if (lines.length <= cap) return [...lines];
    return [...lines.slice(0, cap - 1), `… ${lines.length - cap + 1} more lines omitted`];
}

export function exerciseSetsReader(rows: readonly OccurrenceInput[] | undefined, dateOf: DateOf, context: BuildContext) {
    const kept = detailedIds(rows ?? [], dateOf, context);
    return (row: OccurrenceInput, base: Base): LedgerValue<string[]> => {
        const absent = (state: 'not_applicable' | 'unavailable') => fact<string[]>(null, { ...base, absent: state });
        if (context.purpose === 'morning') return absent('not_applicable');
        const detail = row.exerciseSets;
        if (!detail) return absent(row.structuredExecutionIds?.length === 0 ? 'not_applicable' : 'unavailable');
        if (detail.value === null) return fact<string[]>(null, { ...base, absent: detail.state });
        if (!kept.has(row.performedOccurrenceId)) return absent('not_applicable');
        return fact(capLines(detail.value, context.bounds.detailLineCap), base);
    };
}
