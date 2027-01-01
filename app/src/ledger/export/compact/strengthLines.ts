/** Strength detail lines: stored 1RMs and the omitted-detail count. */
import { exerciseRefName } from '../../../sessions/stepDisplay.ts';
import { text } from '../markdownText.ts';
import type { LedgerExport } from '../schema.ts';
import { warsawDateOf } from '../window.ts';
import { formatValue } from './compactLines.ts';

type StrengthMax = LedgerExport['facts']['strengthMaxes']['items'][number];

const ORIGINS: Readonly<Record<string, string>> = {
    manual: 'entered by athlete',
    derived: 'estimated from logged sets',
    coach: 'set by coach',
    garmin: 'imported from Garmin',
};

export function strengthMaxLine({ id, fields }: StrengthMax): string {
    const name = text(exerciseRefName({ kind: 'catalog', exerciseId: id }));
    const value = fields.valueKg.value === null ? text(fields.valueKg.state) : `${formatValue(fields.valueKg.value)} kg`;
    const origin = ORIGINS[String(fields.origin.value)] ?? 'origin not recorded';
    const date = warsawDateOf(typeof fields.recordedAt.value === 'string' ? fields.recordedAt.value : undefined);
    return `${name}: ${value} (${origin}, ${date ?? 'date not recorded'})`;
}

/** Occurrences with structured work whose set lines fell past the per-purpose cap. */
export function omittedDetailLines(ledger: LedgerExport): string[] {
    if (ledger.purpose === 'morning') return [];
    const omitted = ledger.facts.performedTraining.items.filter(row =>
        row.fields.exerciseSets.state === 'not_applicable' && row.fields.workSets.value !== null).length;
    return omitted ? [`exercise detail omitted for ${omitted} older occurrence${omitted === 1 ? '' : 's'} (export cap)`, ''] : [];
}
