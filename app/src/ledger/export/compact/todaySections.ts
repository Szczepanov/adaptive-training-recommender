import { addDaysToLocalDateString } from '../../../utils/localDate.ts';
import { text } from '../markdownText.ts';
import type { LedgerExport, LedgerFlag, LedgerRecord, LedgerState } from '../schema.ts';
import { PLACEMENT_FORWARD_DAYS } from '../window.ts';
import {
    absentRecordLine,
    baselinedRecordLines,
    type BaselineTripletKeys,
    CHECKIN_BASELINE_TRIPLETS,
    RECOVERY_BASELINE_TRIPLETS,
} from './baselineLines.ts';
import { dominantSource, groupLabel } from './compactLines.ts';
import { flagScopeParts } from './flagLines.ts';
import { scheduleSection, type ConsumedSchedule } from './plannedBlocks.ts';
import { yesterdaySection } from './yesterdaySection.ts';

export interface TodaySections {
    lines: string[];
    /** Record ids already shown here; later sections skip them so nothing is printed twice. */
    consumedIds: ReadonlySet<string>;
    /** Planned-session ids already shown; a stored placement with the same id is tracked above. */
    consumedPlannedIds: ReadonlySet<string>;
    /** Fact collections whose baselined fields and 28d deltas were rendered under Today. */
    baselinedCollections: ReadonlySet<'recovery' | 'checkins'>;
    /** Individual field names that had a non-null Today value with inline baseline info. */
    baselinedFields: ReadonlySet<string>;
    /** Delta keys (`*_delta28d`) whose inline delta text was rendered under Today. */
    renderedDeltas: ReadonlySet<string>;
}

/** `<id> <active|inactive|unknown> (<state>; definition v; session s; evaluated t)`, notes as in Flags. */
function flagsLine(flags: LedgerFlag[], date: string): string {
    const today = flags.filter(flag => flag.observedOn === date);
    if (!today.length) return `flags: none evaluated for ${text(date)}`;
    const repeats = (flag: LedgerFlag) => today.filter(other => other.id === flag.id).length > 1;
    const label = (flag: LedgerFlag) => {
        const word = flag.active === true ? 'active' : flag.active === false ? 'inactive' : 'unknown';
        const state = flag.state === 'measured' && flag.active !== null ? '' : text(flag.state);
        const notes = [state, ...flagScopeParts(flag, repeats(flag))].filter(Boolean);
        return `${word}${notes.length ? ` (${notes.join('; ')})` : ''}`;
    };
    return `flags: ${today.map(flag => `${text(flag.id)} ${label(flag)}`).join('; ')}`;
}

function todayRecords(
    ledger: LedgerExport, label: string, collection: { state: LedgerState; source: string; items: LedgerRecord[] },
    derivedId: string, triplets: Readonly<Record<string, BaselineTripletKeys>>, consumed: Set<string>,
    baselinedFields: Set<string>, renderedDeltas: Set<string>,
): string[] {
    const rows = collection.items.filter(row => row.observedOn === ledger.asOfDate);
    if (!rows.length) return [absentRecordLine(label, ledger.asOfDate, collection.state)];
    for (const row of rows) {
        consumed.add(row.id);
        for (const field of Object.keys(triplets)) {
            const val = row.fields[field]?.value;
            if (val !== null && val !== undefined) baselinedFields.add(field);
        }
    }
    const group = dominantSource(collection.items.flatMap(row => Object.entries(row.fields)));
    return [`${label} (${groupLabel(collection.source, group)}):`,
        ...rows.flatMap(row => baselinedRecordLines(ledger, row, derivedId, triplets, group, renderedDeltas))];
}

function upcomingSection(ledger: LedgerExport, consumed: ConsumedSchedule): string[] {
    const forward = PLACEMENT_FORWARD_DAYS[ledger.purpose];
    if (forward === 0) return [];
    const start = addDaysToLocalDateString(ledger.asOfDate, 1);
    const end = addDaysToLocalDateString(ledger.window.endDate, forward);
    const empty = `planned: no sessions or rest days after ${text(ledger.asOfDate)} through ${text(end)}`;
    return [`## Upcoming (${text(start)}…${text(end)})`,
        ...scheduleSection(ledger, date => date > ledger.asOfDate, empty, consumed), ''];
}

/** Today, Yesterday and Upcoming: what the athlete needs first; sets the ids they consumed. */
export function renderTodaySections(ledger: LedgerExport): TodaySections {
    const consumed = new Set<string>();
    const schedule: ConsumedSchedule = { placements: consumed, planned: new Set() };
    const baselinedCollections = new Set<'recovery' | 'checkins'>();
    const baselinedFields = new Set<string>();
    const renderedDeltas = new Set<string>();
    if (ledger.facts.checkins.items.some(row => row.observedOn === ledger.asOfDate)) baselinedCollections.add('checkins');
    if (ledger.facts.recovery.items.some(row => row.observedOn === ledger.asOfDate)) baselinedCollections.add('recovery');
    const lines = [
        `## Today (${text(ledger.asOfDate)})`,
        ...todayRecords(ledger, 'check-in', ledger.facts.checkins, 'subjective_baselines', CHECKIN_BASELINE_TRIPLETS, consumed, baselinedFields, renderedDeltas),
        ...todayRecords(ledger, 'recovery', ledger.facts.recovery, 'biometric_baselines', RECOVERY_BASELINE_TRIPLETS, consumed, baselinedFields, renderedDeltas),
        flagsLine(ledger.flags, ledger.asOfDate),
        ...scheduleSection(ledger, date => date === ledger.asOfDate,
            `planned: no session or rest day planned for ${text(ledger.asOfDate)}`, schedule),
        '',
        ...yesterdaySection(ledger, consumed),
        ...upcomingSection(ledger, schedule),
    ];
    return { lines, consumedIds: consumed, consumedPlannedIds: schedule.planned, baselinedCollections, baselinedFields, renderedDeltas };
}
