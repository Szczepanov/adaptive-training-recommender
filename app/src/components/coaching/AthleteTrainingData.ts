/** Read-only loaders for the coach's Training tab. Nothing here writes. */
import { missedSessions } from '../../planShift/planShift';
import { readShiftState } from '../../planShift/shiftState';
import { anthropometryService } from '../../services/anthropometryService';
import { checkinService } from '../../services/checkinService';
import { resolvePinned } from '../../services/ledgerStructuredWork';
import { preferencesService } from '../../services/preferencesService';
import { sessionExecutionService } from '../../services/sessionExecutionService';
import type { NormalizedExecutionRecord } from '../../sessions/legacyStrengthAdapter';
import { plainExerciseLines } from '../../training-occurrence/completedWorkoutMarkdown';
import { prescriptionContexts } from '../../training-occurrence/prescriptionContext';
import { buildSessionLevelChoices, buildStructuredStepDetails } from '../../training-occurrence/structuredSetDetail';
import { addDaysToLocalDateString } from '../../utils/localDate';
import type { UserPreferences } from '../../engine/models';
import { CoachAreaError, requireCoachData } from './CoachArea';

const SESSION_DAYS = 28;
const CHECKIN_DAYS = 14;
const WEIGHT_DAYS = 90;

export interface AthleteSessionRecord { id: string; date: string; title: string; sessionRpe?: number; notes?: string; lines: string[] }

async function sessionRecord(athleteId: string, row: NormalizedExecutionRecord): Promise<AthleteSessionRecord> {
    const { execution } = row;
    const entries = row.entries.filter(entry => !entry.deletedAt);
    const base = {
        id: execution.executionId, date: execution.date, sessionRpe: execution.sessionRpe, notes: execution.notes,
    };
    const resolved = await resolvePinned(athleteId, row);
    const unreadable = { ...base, title: 'Session', lines: [`${entries.length} sets logged. The prescription could not be read.`] };
    if (!('definition' in resolved)) return unreadable;
    try {
        const { definition } = resolved;
        const lines = plainExerciseLines(
            buildStructuredStepDetails(definition, entries, []),
            buildSessionLevelChoices(definition, entries),
            { contexts: prescriptionContexts(definition) },
        );
        return { ...base, title: definition.title, lines };
    } catch {
        return unreadable;
    }
}

export async function loadAthleteSessions(athleteId: string, today: string) {
    const result = await sessionExecutionService.getExecutionsInRange(
        athleteId, addDaysToLocalDateString(today, -SESSION_DAYS), addDaysToLocalDateString(today, 1));
    const completed = result.executions.filter(row => row.execution.state === 'completed')
        .sort((a, b) => b.execution.startedAt.localeCompare(a.execution.startedAt));
    return {
        sessions: await Promise.all(completed.map(row => sessionRecord(athleteId, row))),
        incomplete: result.invalidRecords > 0,
    };
}

export async function loadAthleteMissed(athleteId: string, today: string) {
    const read = await readShiftState(athleteId, today, { askAboutActivities: false });
    if (read.kind === 'incomplete') throw new CoachAreaError('Could not read the plan completely. Try again.');
    if (read.kind === 'no_plan') return [];
    return missedSessions(read.state.input).map(item => ({ id: item.session.id, date: item.date, title: item.session.title }));
}

export async function loadAthleteCheckins(athleteId: string, today: string) {
    const rows = requireCoachData(await checkinService.getCheckinsInRangeState(
        athleteId, addDaysToLocalDateString(today, -CHECKIN_DAYS), addDaysToLocalDateString(today, 1)), () => []);
    return [...rows].sort((a, b) => b.date.localeCompare(a.date));
}

export async function loadAthleteWeights(athleteId: string, today: string) {
    const [entries, preferences] = await Promise.all([
        anthropometryService.getEntriesInRange(athleteId, addDaysToLocalDateString(today, -WEIGHT_DAYS), today),
        preferencesService.getPreferencesState(athleteId),
    ]);
    const profile = requireCoachData<UserPreferences | null>(preferences, () => null)?.performanceProfile;
    return {
        current: profile?.weightKg ?? null,
        logged: entries.flatMap(entry => entry.measurements.filter(item => item.metricId === 'body_mass_kg')
            .map(item => ({ date: entry.date, value: item.value }))).reverse(),
    };
}

export interface AthleteWeeklyExport { text: string; unreadable: string[] }

/** The same planning export the athlete's own "Export for AI" renders in ledger mode. */
export async function buildAthleteWeeklyExport(athleteId: string, today: string): Promise<AthleteWeeklyExport> {
    const [{ ledgerExportService }, { renderLedgerExportCompact }] = await Promise.all([
        import('../../services/ledgerExportService'),
        import('../../ledger/export/compact/renderLedgerExportCompact'),
    ]);
    const ledger = await ledgerExportService.build(athleteId, { asOfDate: today, purpose: 'planning' });
    return {
        text: renderLedgerExportCompact(ledger),
        unreadable: ledger.sources.filter(source => source.state === 'unavailable').map(source => source.source),
    };
}
