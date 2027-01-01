/** Today / Upcoming schedule: the governed plan rows, then placements the plan does not contain. */
import { text } from '../markdownText.ts';
import type { LedgerExport, LedgerValue } from '../schema.ts';
import { dominantSource, formatValue, groupLabel, missingLine, sourceTag, type FieldEntry } from './compactLines.ts';
import { historyLine, placementBlock } from './placementBlocks.ts';

type Planned = LedgerExport['coachingHistory']['plannedSessions']['items'][number];
type Placement = LedgerExport['coachingHistory']['placements']['items'][number];

const present = (value: LedgerValue<unknown>) => value.value !== null && value.value !== undefined;
const codeUnitCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byDate = <T extends { id: string; observedOn: string | null }>(a: T, b: T) =>
    codeUnitCompare(a.observedOn ?? '', b.observedOn ?? '') || codeUnitCompare(a.id, b.id);

function plannedHeader(row: Planned, group: string | undefined): string {
    const { title, priority, status, changedByAthlete } = row.fields;
    const changed = changedByAthlete.value === true ? ', changed by athlete'
        : present(changedByAthlete) ? '' : ', athlete changes unknown';
    return [
        text(row.observedOn),
        present(title) ? `${text(title.value)}${sourceTag(title, group)}` : '',
        present(priority) ? `[${text(priority.value)}]` : '',
        `(${present(status) ? text(status.value) : text(status.state)}${changed})`,
        text(row.id),
    ].filter(Boolean).join(' ');
}

function gatingLine({ modality, intensity, durationMin, durationMax }: Planned['fields']): string[] {
    const duration = present(durationMin) && present(durationMax)
        ? `${formatValue(durationMin.value)}–${formatValue(durationMax.value)} min` : '';
    const parts = [
        present(modality) ? text(modality.value) : '',
        present(intensity) ? `intensity ${text(intensity.value)}` : '',
        duration,
    ].filter(Boolean);
    return parts.length ? [parts.join(' · ')] : [];
}

function plannedBlock(row: Planned, placement: Placement | undefined, withPrescription: boolean, group: string | undefined): string[] {
    if (row.fields.kind.value === 'rest') return [`${text(row.observedOn)} rest day (authored) ${text(row.id)}`];
    const { summary, prescription, fallback, priority, modality, intensity, durationMin, durationMax } = row.fields;
    const leaves: FieldEntry[] = [['priority', priority], ['modality', modality], ['intensity', intensity],
        ['durationMin', durationMin], ['durationMax', durationMax], ['summary', summary],
        ...(withPrescription ? [['prescription', prescription] as const] : []), ['fallback', fallback]];
    const history = placement?.fields.statusHistory;
    // An unreadable history is a gap to name; one that is not recorded at all is not.
    if (history && (history.state === 'unavailable' || history.state === 'invalid')) leaves.push(['statusHistory', history]);
    const missing = missingLine(leaves, group);
    const lines = withPrescription && Array.isArray(prescription.value) ? prescription.value : [];
    return [
        plannedHeader(row, group),
        ...gatingLine(row.fields),
        ...(present(summary) ? [`summary: ${text(summary.value)}${sourceTag(summary, group)}`] : []),
        ...lines.map(line => `- ${text(line)}`),
        ...(present(fallback) ? [`fallback: ${text(fallback.value)}${sourceTag(fallback, group)}`] : []),
        ...(placement ? historyLine(placement.fields.statusHistory) : []),
        ...(missing ? [missing] : []),
    ];
}

/** State and reason of the schedule read, printed whenever it is not a clean measurement. */
function scheduleStateLine(ledger: LedgerExport): string[] {
    const { state } = ledger.coachingHistory.plannedSessions;
    if (state === 'measured') return [];
    const reason = ledger.sources.find(source => source.source === 'external_plan_schedule')?.reason;
    return [`planned schedule: ${text(state)}${reason ? ` (${text(reason)})` : ''}`];
}

function plannedLines(ledger: LedgerExport, rows: readonly Planned[]): string[] {
    const collection = ledger.coachingHistory.plannedSessions;
    const placements = new Map(ledger.coachingHistory.placements.items.map(row => [row.id, row]));
    const group = dominantSource(collection.items.flatMap(row => Object.entries(row.fields)));
    const withPrescription = (row: Planned) => ledger.purpose !== 'morning' || row.observedOn === ledger.asOfDate;
    const omitted = rows.some(row => !withPrescription(row) && present(row.fields.prescription));
    return [
        `planned sessions (${groupLabel(collection.source, group)}):`,
        ...(omitted ? [`prescription lines after ${text(ledger.asOfDate)} are omitted in the morning export`] : []),
        ...rows.flatMap(row => plannedBlock(row, placements.get(row.id), withPrescription(row), group)),
    ];
}

/** Placement rows the schedule does not carry; only a measured schedule can call them removed. */
function unplannedLines(ledger: LedgerExport, rows: readonly Placement[]): string[] {
    const placements = ledger.coachingHistory.placements;
    const group = dominantSource(placements.items.flatMap(row => Object.entries(row.fields)));
    const measured = ledger.coachingHistory.plannedSessions.state === 'measured';
    const label = groupLabel(placements.source, group);
    return [
        measured
            ? `placements outside the schedule (the plan in force on that date does not include them), ${label}:`
            : `placements (${label}):`,
        ...rows.flatMap(row => placementBlock(row, group)),
    ];
}

/**
 * Placements the planned rows already speak for. A stored date that disagrees with the planned one
 * stays visible unless the schedule is measured, and so authoritative.
 */
function coveredPlacements(ledger: LedgerExport): ReadonlySet<string> {
    const collection = ledger.coachingHistory.plannedSessions;
    const plannedDates = new Map(collection.items.map(row => [row.id, row.observedOn]));
    return new Set(ledger.coachingHistory.placements.items
        .filter(row => plannedDates.has(row.id)
            && (collection.state === 'measured' || plannedDates.get(row.id) === row.observedOn))
        .map(row => row.id));
}

/** Ids already printed. A planned row and its stored placement share one id but may not both be shown. */
export interface ConsumedSchedule {
    placements: Set<string>;
    planned: Set<string>;
}

/** The schedule for the dates `includes` selects; ids that need no reprint are added to `consumed`. */
export function scheduleSection(
    ledger: LedgerExport, includes: (date: string) => boolean, emptyText: string, consumed: ConsumedSchedule,
): string[] {
    const inSection = <T extends { observedOn: string | null }>(row: T) => row.observedOn !== null && includes(row.observedOn);
    const collection = ledger.coachingHistory.plannedSessions;
    const planned = collection.items.filter(inSection).sort(byDate);
    const covered = coveredPlacements(ledger);
    const others = ledger.coachingHistory.placements.items
        .filter(row => inSection(row) && !covered.has(row.id)).sort(byDate);
    planned.forEach(row => consumed.planned.add(row.id));
    [...planned.filter(row => covered.has(row.id)), ...others].forEach(row => consumed.placements.add(row.id));
    return [
        ...scheduleStateLine(ledger),
        ...(planned.length ? plannedLines(ledger, planned) : collection.state === 'measured' ? [emptyText] : []),
        ...(others.length ? unplannedLines(ledger, others) : []),
    ];
}
