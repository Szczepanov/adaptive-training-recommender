/** One-record user-context sections (equipment, guardrails, environment, preferences). */
import { text } from '../markdownText.ts';
import type { ContextRecord, LedgerRecord, LedgerValue } from '../schema.ts';
import {
    collapsedLine,
    dominantSource,
    entryLines,
    type FieldEntry,
    formatValue,
    groupLabel,
    missingLine,
} from './compactLines.ts';

export const isPresentField = (leaf: LedgerValue<unknown> | undefined): leaf is LedgerValue<unknown> =>
    leaf !== undefined && leaf.value !== null && leaf.value !== undefined;

export function isDefaultUnsupportedMeta(key: string, value: LedgerValue<unknown>): boolean {
    return (key === 'since' || key === 'revisions')
        && (value.value === null || value.value === undefined)
        && value.state === 'not_yet_supported'
        && value.source === 'ledger';
}

export function recordEntries(row: LedgerRecord, stripUnsupportedMeta = false): FieldEntry[] {
    const entries: FieldEntry[] = Object.entries(row.fields);
    if ('since' in row && 'revisions' in row) {
        const context = row as ContextRecord;
        entries.push(['since', context.since], ['revisions', context.revisions]);
    }
    return stripUnsupportedMeta
        ? entries.filter(([key, value]) => !isDefaultUnsupportedMeta(key, value))
        : entries;
}

const MODALITY_FIELDS: readonly (readonly [string, string])[] = [
    ['preferredModalities', 'preferred'],
    ['deprioritizedModalities', 'deprioritized'],
    ['avoidedModalities', 'avoided'],
    ['unavailableModalities', 'unavailable'],
];
const MODALITY_LABELS = new Map(MODALITY_FIELDS);

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function booleanSingletonBody(name: 'equipment' | 'guardrails', entries: readonly FieldEntry[], group: string | undefined): string[] | null {
    const present = entries.filter(([, value]) => value.value !== null && value.value !== undefined);
    if (!present.length) return null;
    const allMeasuredBooleans = present.every(([key, value]) =>
        key !== 'since' && key !== 'revisions'
        && value.state === 'measured' && value.source === group && typeof value.value === 'boolean');
    if (!allMeasuredBooleans) return null;
    const missing = missingLine(entries, group);
    if (name === 'equipment') {
        const yes = present.filter(([, v]) => v.value === true).map(([k]) => text(k));
        const no = present.filter(([, v]) => v.value === false).map(([k]) => text(k));
        const summary = [yes.length ? `yes: ${yes.join(', ')}` : '', no.length ? `no: ${no.join(', ')}` : ''].filter(Boolean).join(' · ');
        return [summary, ...(missing ? [missing] : [])];
    }
    const active = present.filter(([, v]) => v.value === true).map(([k]) => text(k));
    const inactiveCount = present.length - active.length;
    const line = active.length === 0
        ? 'none active'
        : inactiveCount > 0 ? `active: ${active.join(', ')} (others false)` : `active: ${active.join(', ')}`;
    return [line, ...(missing ? [missing] : [])];
}

const ENVIRONMENT_COMPACT_FIELDS: ReadonlySet<string> = new Set([
    'defaultEnvironment',
    'weekdayMaxMinutes',
    'weekendMaxMinutes',
]);

function environmentBody(entries: readonly FieldEntry[], group: string | undefined): string[] | null {
    const present = entries.filter(([, value]) => isPresentField(value));
    if (!present.length) return null;
    const eligible = present.every(([key, value]) =>
        ENVIRONMENT_COMPACT_FIELDS.has(key) && value.state === 'measured' && value.source === group);
    if (!eligible) return null;

    const byKey = new Map(present);
    const defaultEnv = byKey.get('defaultEnvironment');
    const weekday = byKey.get('weekdayMaxMinutes');
    const weekend = byKey.get('weekendMaxMinutes');
    const maxParts = [
        weekday ? `${formatValue(weekday.value)} min weekday` : '',
        weekend ? `${formatValue(weekend.value)} min weekend` : '',
    ].filter(Boolean);
    const summary = [
        defaultEnv ? `default: ${formatValue(defaultEnv.value)}` : '',
        maxParts.length ? `max: ${maxParts.join(', ')}` : '',
    ].filter(Boolean).join(' · ');
    const missing = missingLine(entries, group);
    return [summary, ...(missing ? [missing] : [])];
}

const SCALAR_PREFERENCE_FIELDS: ReadonlySet<string> = new Set([
    'preferredRecoveryStyle',
    'preferredTimeOfDay',
    'defaultWeekdayTimeMin',
    'defaultWeekendTimeMin',
]);

function preferencesBody(entries: readonly FieldEntry[], group: string | undefined): string[] | null {
    const folded = new Set<string>();
    const byKey = new Map<string, LedgerValue<unknown>>();
    const nonEmpty: string[] = [];
    const emptyLabels: string[] = [];
    let hasModalities = false;

    for (const [key, value] of entries) {
        const label = MODALITY_LABELS.get(key);
        if (label && value.state === 'measured' && value.source === group && isStringArray(value.value)) {
            folded.add(key);
            hasModalities = true;
            if (value.value.length) nonEmpty.push(`${label}: ${value.value.map(item => text(item)).join(', ')}`);
            else emptyLabels.push(label);
            continue;
        }
        if (SCALAR_PREFERENCE_FIELDS.has(key) && isPresentField(value) && value.state === 'measured' && value.source === group) {
            folded.add(key);
            byKey.set(key, value);
        }
    }
    if (!folded.size) return null;

    const recovery = byKey.get('preferredRecoveryStyle');
    const timeOfDay = byKey.get('preferredTimeOfDay');
    const weekday = byKey.get('defaultWeekdayTimeMin');
    const weekend = byKey.get('defaultWeekendTimeMin');
    const defaultTimeParts = [
        weekday ? `${formatValue(weekday.value)} min weekday` : '',
        weekend ? `${formatValue(weekend.value)} min weekend` : '',
    ].filter(Boolean);
    const scalarLine = [
        recovery ? `recovery: ${formatValue(recovery.value)}` : '',
        timeOfDay ? `timeOfDay: ${formatValue(timeOfDay.value)}` : '',
        defaultTimeParts.length ? `defaultTime: ${defaultTimeParts.join(', ')}` : '',
    ].filter(Boolean).join(' · ');

    const restPresent = entries
        .filter(([key, value]) => !folded.has(key) && isPresentField(value));
    const presentLines = entryLines(restPresent, group);
    const main = nonEmpty.join(' · ');
    const noneNote = emptyLabels.length ? `none ${emptyLabels.join('/')}` : '';
    const modalitiesLine = !hasModalities ? null
        : main && noneNote ? `modalities: ${main} (${noneNote})`
            : main ? `modalities: ${main}`
                : `modalities: ${noneNote}`;
    const missing = missingLine(entries, group);
    return [
        ...(scalarLine ? [scalarLine] : []),
        ...presentLines,
        ...(modalitiesLine ? [modalitiesLine] : []),
        ...(missing ? [missing] : []),
    ];
}

export function singletonLines(name: string, row: ContextRecord, stripUnsupportedMeta: boolean): string[] {
    const entries = recordEntries(row, stripUnsupportedMeta);
    const group = dominantSource(Object.entries(row.fields));
    const collapsed = collapsedLine(name, entries, group);
    // The heading names the group source even when the record collapses (source per group).
    const heading = `### ${text(name)} (${groupLabel(undefined, group)})`;
    if (collapsed) return [heading, collapsed];
    if (name === 'equipment' || name === 'guardrails') {
        const compact = booleanSingletonBody(name, entries, group);
        if (compact) return [heading, ...compact];
    }
    if (name === 'environment') {
        const compact = environmentBody(entries, group);
        if (compact) return [heading, ...compact];
    }
    if (name === 'preferences') {
        const compact = preferencesBody(entries, group);
        if (compact) return [heading, ...compact];
    }
    return [heading, ...entryLines(entries, group)];
}
