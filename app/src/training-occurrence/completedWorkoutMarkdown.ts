/**
 * Markdown session report for the Completed Workout card.
 *
 * Written for an external AI coach that reads it pasted into a chat. It renders the output of
 * `exportCompletedWorkoutToJson`, never the raw view, so the JSON and Markdown exports cannot
 * disagree. Absent data reads "not recorded" -- never a fabricated zero. Nothing user-identifying
 * is printed: the only identifier is the occurrence id on the final `ref:` line.
 *
 * Pure: the caller supplies the hydrated view, `exportedAt` and any responses.
 */
import type { ExerciseRef, RangeOrNumber, SessionLoad } from '../sessions/models';
import { exerciseRefKey } from '../sessions/stepDisplay';
import type { ResponseWindow } from '../responses/models';
import { text } from '../ledger/export/markdownText';
import { collectIdentityValues, redactText } from '../ledger/export/stripIdentity';
import type { CompletedWorkoutView } from './completedWorkoutView';
import type { PrescriptionContext } from './prescriptionContext';
import type { PrescribedStepTarget, StepChoiceDetail, StructuredStepDetail } from './structuredSetDetail';
import {
    exportCompletedWorkoutToJson,
    exportExercise,
    exportPrescription,
    type CompletedWorkoutExport,
    type CompletedWorkoutResponsesInput,
    type ExportedExercise,
    type ExportedPerformedSet,
    type ExportedPrescription,
    type ExportedSessionResponse,
    type StructuredEntriesRead,
} from './completedWorkoutJsonExport';

const NOT_RECORDED = 'not recorded';

type SafeText = (raw: string) => string;

/** Trims, redacts identities/e-mails, and escapes Markdown metacharacters and newlines. */
function makeSafeText(hidden: ReadonlySet<string>): SafeText {
    return (raw: string): string => text(redactText(raw.trim(), hidden));
}

function sidePrefix(set: ExportedPerformedSet): string {
    return set.side === 'left' || set.side === 'right' ? `${set.side} ` : '';
}

function range(value: RangeOrNumber): string {
    return typeof value === 'number' ? String(value) : `${value.min}–${value.max}`;
}

// Stored revisions may hold values the definition validator never checked (rest, effort, tempo).
interface Limits { min: number; max: number }
const RIR_LIMITS: Limits = { min: 0, max: 10 };
const RPE_LIMITS: Limits = { min: 1, max: 10 };
const REST_LIMITS: Limits = { min: 0, max: Infinity };

function isRange(value: unknown, limits: Limits): value is RangeOrNumber {
    const within = (item: unknown): item is number =>
        typeof item === 'number' && Number.isFinite(item) && item >= limits.min && item <= limits.max;
    if (typeof value !== 'object' || value === null) return within(value);
    const { min, max } = value as { min?: unknown; max?: unknown };
    return within(min) && within(max) && min <= max;
}

function labelled(value: unknown, limits: Limits, print: (readable: RangeOrNumber) => string, label: string): string {
    return isRange(value, limits) ? print(value) : `${label} not readable`;
}

function loadText(load: SessionLoad, safe: SafeText, priorStep?: string): string {
    const percentage = load.kind === 'percent_max' || load.kind === 'percent_one_rm' || load.kind === 'relative_step';
    if (percentage && !Number.isFinite(load.percent)) return 'load not readable';
    switch (load.kind) {
        case 'mass': return `${range(load.kg)} kg`;
        case 'bodyweight': return 'bodyweight';
        case 'band': return `${safe(load.bandColor)} band`;
        case 'percent_max': return `${load.percent}% max`;
        case 'percent_one_rm': return `${load.percent}% 1RM`;
        case 'relative_step': return `${load.percent}% of ${priorStep ? safe(priorStep) : 'a prior step'}`;
        case 'descriptive': return safe(load.display ?? load.description ?? 'descriptive load');
        case 'unloaded': return 'unloaded';
    }
}

function exerciseRefLabel(ref: ExerciseRef, safe: SafeText): string {
    return safe(ref.kind === 'catalog' ? ref.exerciseId.replaceAll('_', ' ') : ref.name);
}

/** `3×4–6 @ 120 kg, RPE 8, rest 180 s, tempo 3-1-1-0`; only parts present are printed. */
function prescriptionText(p: ExportedPrescription, safe: SafeText, context: PrescriptionContext = {}): string {
    const count = range(context.blockRounds ?? p.sets);
    const sets = p.reps !== undefined ? `${count}×${range(p.reps)}`
        : p.seconds !== undefined ? `${count}×${range(p.seconds)} s`
            : p.meters !== undefined ? `${count}×${range(p.meters)} m`
                : `${count} sets`;
    const dose = [context.dose ?? sets, context.laterality].filter(Boolean).join(' ');
    const parts = [p.load ? `${dose} @ ${loadText(p.load, safe, context.priorStep)}` : dose];
    const authored = p.targetRir !== undefined || p.targetRpe !== undefined;
    const rir = authored ? p.targetRir : context.rir;
    const rpe = authored ? p.targetRpe : context.rpe;
    if (rir !== undefined) parts.push(labelled(rir, RIR_LIMITS, value => `RIR ${range(value)}`, 'RIR'));
    if (rpe !== undefined) parts.push(labelled(rpe, RPE_LIMITS, value => `RPE ${range(value)}`, 'RPE'));
    if (context.effortUnreadable) parts.push('effort not readable');
    if (p.restSeconds !== undefined) parts.push(labelled(p.restSeconds, REST_LIMITS, value => `rest ${range(value)} s`, 'rest'));
    if (p.tempo) parts.push(typeof p.tempo === 'string' ? `tempo ${safe(p.tempo)}` : 'tempo not readable');
    if (context.blockRounds !== undefined) parts.push(`${count} block ${context.blockRounds === 1 ? 'round' : 'rounds'}`);
    return parts.join(', ');
}

/** `, best 42 cm` for a logged set of jumps; empty otherwise. */
function jumpSuffix(set: ExportedPerformedSet): string {
    return [
        set.jumpHeightCm !== undefined ? `, best ${set.jumpHeightCm} cm` : '',
        set.jumpDistanceMeters !== undefined ? `, best ${set.jumpDistanceMeters} m` : '',
    ].join('');
}

function setBody(set: ExportedPerformedSet): string {
    const kg = set.weightKg !== undefined ? ` @ ${set.weightKg} kg` : '';
    switch (set.kind) {
        case 'repetition':
            if (set.reps === undefined) return `reps: ${NOT_RECORDED}${kg}`;
            return `${set.weightKg !== undefined ? `${set.reps} @ ${set.weightKg} kg` : `${set.reps} reps`}${jumpSuffix(set)}`;
        case 'duration':
            return `${set.durationSeconds !== undefined ? `${set.durationSeconds} s` : `duration: ${NOT_RECORDED}`}${kg}`;
        case 'distance':
        case 'sprint':
            return `${set.distanceMeters !== undefined ? `${set.distanceMeters} m` : `distance: ${NOT_RECORDED}`}${set.durationSeconds !== undefined ? ` in ${set.durationSeconds} s` : ''}${kg}`;
        case 'jump_attempt': {
            const height = set.heightInches !== undefined ? `${set.heightInches} in` : undefined;
            const distance = set.distanceMeters !== undefined ? `${set.distanceMeters} m` : undefined;
            return `jump ${[height, distance].filter(Boolean).join(' / ') || NOT_RECORDED}`;
        }
        case 'checkoff':
            return set.completed === false ? 'not done' : 'done';
        case 'choice':
            return 'choice';
    }
}

function effortText(set: ExportedPerformedSet): string {
    const effort = set.effort;
    if (!effort) return '';
    const parts: string[] = [];
    if (effort.rir !== undefined) parts.push(`RIR ${effort.rir}`);
    if (effort.rpe !== undefined) parts.push(`RPE ${effort.rpe}`);
    if (effort.velocityLossPercent !== undefined) parts.push(`velocity loss ${effort.velocityLossPercent}%`);
    if (effort.techniqueMet !== undefined) parts.push(effort.techniqueMet ? 'technique met' : 'technique not met');
    return parts.length > 0 ? `, ${parts.join(', ')}` : '';
}

type ChoiceIndex = ReadonlyMap<string, StepChoiceDetail>;

function choiceLabel(choice: StepChoiceDetail, safe: SafeText): string {
    return safe(choice.optionLabel ?? choice.optionId);
}

/** Names the choice a set was done under, but only when it is no longer the effective one:
 * a later correction must not relabel work performed before it. */
function governingChoiceText(set: ExportedPerformedSet, choices: ChoiceIndex, logComplete: boolean, safe: SafeText): string {
    if (!set.governingChoiceEntryId) return '';
    const governing = choices.get(set.governingChoiceEntryId);
    // Only a complete read shows the choice is gone (deleted entries are not in the log);
    // after a partial or unknown read it may simply be one of the unreadable records.
    if (!governing) return logComplete ? ' · under a choice no longer in the log' : ' · under a choice that could not be read';
    return governing.effective ? '' : ` · under earlier choice: ${choiceLabel(governing, safe)}`;
}

const EFFORT_KINDS: ReadonlySet<ExportedPerformedSet['kind']> = new Set(['repetition', 'duration', 'distance', 'sprint', 'jump_attempt']);

function workSetLine(
    set: ExportedPerformedSet, choices: ChoiceIndex, logComplete: boolean, safe: SafeText, markMissingEffort = false,
): string {
    // A trailing rest that ran until the session ended is not a rest the athlete took.
    const rest = set.rest && set.rest.endReason !== 'session_ended' ? ` · rest ${set.rest.actualSeconds} s` : '';
    const swap = set.performedExercise ? ` · performed as ${exerciseRefLabel(set.performedExercise, safe)}` : '';
    const effort = effortText(set) || (markMissingEffort && EFFORT_KINDS.has(set.kind) ? ', effort not recorded' : '');
    return `${set.setNumber}: ${sidePrefix(set)}${setBody(set)}${effort}${rest}${swap}${governingChoiceText(set, choices, logComplete, safe)}`;
}

function exerciseHeading(exercise: ExportedExercise, safe: SafeText, context?: PrescriptionContext): string {
    const planned = prescriptionText(exercise.prescribed, safe, context);
    if (exercise.choiceOnly) return `## Choice: ${safe(exercise.name)}`;
    if (exercise.unplanned) return `## Added: ${safe(exercise.name)} (unplanned)`;
    if (exercise.performedStatus !== 'performed') {
        const optional = exercise.optional ? ' (optional)' : '';
        const name = safe(exercise.plannedName ?? exercise.name);
        // "Not performed" is a claim about the whole set log; without a complete read it is unknown.
        return exercise.performedStatus === 'not_performed'
            ? `## Not performed: ${name} (planned ${planned})${optional}`
            : `## Unknown: ${name} (planned ${planned})${optional} — set log not fully readable`;
    }
    if (exercise.plannedName) {
        return `## ${safe(exercise.plannedName)} — swapped to ${safe(exercise.name)}`;
    }
    return `## ${safe(exercise.name)} — planned ${planned}`;
}

function choiceLine(choice: StepChoiceDetail, safe: SafeText): string {
    const reason = choice.reason ? ` (reason: ${safe(choice.reason)})` : '';
    const prefix = choice.effective ? 'choice'
        : choice.supersededByChoiceEntryId ? 'choice (later corrected)'
            : 'choice (not applied)';
    return `${prefix}: ${choiceLabel(choice, safe)}${reason}`;
}

function choiceLines(choices: readonly StepChoiceDetail[] | undefined, safe: SafeText): string[] {
    return (choices ?? []).map(choice => choiceLine(choice, safe));
}

function structuredLogLine(view: CompletedWorkoutView, report: CompletedWorkoutExport, safe: SafeText): string {
    const read = view.sourceReads.structured;
    switch (read.status) {
        case 'available':
            return 'structured log: no exercise steps recorded';
        case 'not_linked':
            return report.providerActivity || report.sources.providers.length > 0
                ? 'structured log: none (provider recording only)'
                : 'structured log: none';
        case 'definition_unresolved':
            return `structured log: unavailable (${safe(read.status)}: ${safe(read.definition)})`;
        default:
            return `structured log: unavailable (${safe(read.status)})`;
    }
}

function exerciseLines(
    exercise: ExportedExercise, choices: ChoiceIndex, logComplete: boolean, safe: SafeText, markMissingEffort = false,
    context?: PrescriptionContext,
): string[] {
    const lines = [exerciseHeading(exercise, safe, context)];
    if (exercise.choiceOnly) return [...lines, ...choiceLines(exercise.choices, safe)];
    const swappedWithSets = Boolean(exercise.plannedName) && !exercise.unplanned && exercise.performedStatus === 'performed';
    if (swappedWithSets) lines.push(`planned: ${prescriptionText(exercise.prescribed, safe, context)}`);
    if (exercise.prescribed.notes) lines.push(`notes: ${safe(exercise.prescribed.notes)}`);
    lines.push(...choiceLines(exercise.choices, safe));
    const warmups = exercise.performed.sets.filter(set => set.isWarmup);
    if (warmups.length > 0) {
        lines.push(`warm-up: ${warmups.map(set => `${sidePrefix(set)}${setBody(set)}${governingChoiceText(set, choices, logComplete, safe)}`).join(', ')}`);
    }
    for (const set of exercise.performed.sets.filter(item => !item.isWarmup)) {
        lines.push(workSetLine(set, choices, logComplete, safe, markMissingEffort));
    }
    return lines;
}

function choiceIndexOf(report: Pick<CompletedWorkoutExport, 'exercises' | 'sessionChoices'>): ChoiceIndex {
    const all = [...report.exercises.flatMap(exercise => exercise.choices ?? []), ...(report.sessionChoices ?? [])];
    return new Map(all.map(choice => [choice.choiceEntryId, choice]));
}

function setLogLine(report: Pick<CompletedWorkoutExport, 'structuredEntries'>): string | undefined {
    const read = report.structuredEntries;
    if (read?.status === 'partial') return `set log: partially unreadable (${read.invalidRecords} unreadable records)`;
    if (read?.status === 'unknown' && read.reason === 'diary_writes_failed') {
        return `set log: may be incomplete (${read.failedWrites} logged changes failed to save on this device)`;
    }
    if (read?.status === 'unknown' && read.reason === 'diary_outbox_unreadable') {
        return 'set log: may be incomplete (this device\'s save queue could not be read)';
    }
    return undefined;
}

function headerLine(report: CompletedWorkoutExport, safe: SafeText): string {
    const date = report.localDate ? safe(report.localDate) : 'date not recorded';
    const definition = report.session?.executedDefinition ? safe(report.session.executedDefinition) : 'definition unknown';
    const state = report.session?.state ? safe(report.session.state) : 'state unknown';
    return `# Session: ${safe(report.title)} — ${date} (${definition}, ${state})`;
}

function summaryLine(report: CompletedWorkoutExport, safe: SafeText): string {
    const session = report.session;
    const duration = report.duration ? `duration: ${report.duration.minutes} min (${safe(report.duration.source)})` : `duration: ${NOT_RECORDED}`;
    const srpe = session?.sessionRpe !== undefined ? `sRPE ${session.sessionRpe}` : `sRPE: ${NOT_RECORDED}`;
    const completed = session?.completedFraction !== undefined
        ? `completed ${Math.round(session.completedFraction * 100)}%`
        : `completed: ${NOT_RECORDED}`;
    const fatigue = session?.unexpectedFatigue !== undefined
        ? `fatigue: ${session.unexpectedFatigue ? 'yes' : 'no'}`
        : `fatigue: ${NOT_RECORDED}`;
    return [duration, srpe, completed, fatigue].join(' · ');
}

const present = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

function garminLine(activity: NonNullable<CompletedWorkoutExport['providerActivity']>): string {
    const parts: string[] = [];
    if (present(activity.durationMin)) parts.push(`${activity.durationMin} min`);
    if (present(activity.averageHr)) parts.push(`avg HR ${activity.averageHr}`);
    if (present(activity.maxHr)) parts.push(`max HR ${activity.maxHr}`);
    if (present(activity.activityTrainingLoad)) parts.push(`load ${activity.activityTrainingLoad}`);
    if (present(activity.trainingEffectAerobic) || present(activity.trainingEffectAnaerobic)) {
        const show = (value: number | null) => (present(value) ? String(value) : 'n/a');
        parts.push(`TE ${show(activity.trainingEffectAerobic)}/${show(activity.trainingEffectAnaerobic)}`);
    }
    return `Garmin: ${parts.length > 0 ? parts.join(' · ') : 'no metrics recorded'}`;
}

function responseValues(response: ExportedSessionResponse, safe: SafeText): string {
    const parts: string[] = [];
    if (response.sessionRpe !== undefined) parts.push(`sRPE ${response.sessionRpe}`);
    if (response.completedFraction !== undefined) parts.push(`completed ${Math.round(response.completedFraction * 100)}%`);
    if (response.unexpectedFatigue !== undefined) parts.push(`fatigue ${response.unexpectedFatigue ? 'yes' : 'no'}`);
    if (response.techniqueNote) parts.push(`technique: ${safe(response.techniqueNote)}`);
    if (response.note) parts.push(`note: ${safe(response.note)}`);
    return parts.length > 0 ? parts.join(', ') : 'no values recorded';
}

function responseLine(response: ExportedSessionResponse, safe: SafeText): string {
    // The response date is printed only when it differs from the session's own date.
    const recordedOn = response.date !== response.sourceSessionDate ? ` (recorded ${safe(response.date)})` : '';
    return `- ${safe(response.window)}${recordedOn}: ${responseValues(response, safe)}`;
}

const RESPONSE_WINDOWS: readonly ResponseWindow[] = ['immediate', 'later_day', 'next_morning'];

function responseLines(report: CompletedWorkoutExport, safe: SafeText): string[] {
    const { responses, responseRead, responseWindows } = report;
    if (responses === undefined || !responseRead || !responseWindows) return [];
    if (responseRead.status === 'failed' || responses === 'unavailable') return ['responses: unavailable (read failed)'];
    const heading = responseRead.status === 'partial'
        ? `responses (partially unreadable: ${responseRead.invalidRecords} records):`
        : 'responses:';
    const lines = [heading];
    for (const window of RESPONSE_WINDOWS) {
        const recorded = responses.filter(response => response.window === window);
        if (recorded.length > 0) lines.push(...recorded.map(response => responseLine(response, safe)));
        else lines.push(`- ${safe(window)}: ${responseWindows[window] === 'unknown' ? 'unknown' : NOT_RECORDED}`);
    }
    return lines;
}

function missingLine(report: CompletedWorkoutExport, safe: SafeText): string | undefined {
    const missing: string[] = [];
    if (!report.duration) missing.push('duration');
    if (report.performedRest && report.performedRest !== 'recorded') missing.push(`performed rest (${safe(report.performedRest)})`);
    return missing.length > 0 ? `missing: ${missing.join(', ')}` : undefined;
}

/** Unescaped, trimmed text: the structured export stores plain lines and escapes at render. */
const plain: SafeText = raw => raw.trim();

/** `4×5 @ 117.5 kg, RPE 7, rest 180 s`, from the same code as the session report. */
export function plannedDoseText(target: PrescribedStepTarget, context?: PrescriptionContext): string {
    return prescriptionText(exportPrescription(target), plain, context);
}

/** The export only: a set logged on the authored exercise is not "performed as" something else. */
function withoutAuthoredRefs(exercise: ExportedExercise): ExportedExercise {
    const authored = exercise.exercise ? exerciseRefKey(exercise.exercise) : undefined;
    const sets = exercise.performed.sets.map(set => {
        const { performedExercise, ...rest } = set;
        return performedExercise && exerciseRefKey(performedExercise) === authored ? rest : set;
    });
    return { ...exercise, performed: { ...exercise.performed, sets } };
}

export interface PlainExerciseOptions {
    entries?: StructuredEntriesRead;
    contexts?: ReadonlyMap<string, PrescriptionContext>;
}

/**
 * The session report's exercise blocks as plain lines: headings without the Markdown marker,
 * detail lines indented, a work set without any recorded effort saying so, and the report's set-log warning
 * when the log is incomplete. Rest events are not an input, so nothing is said about rest.
 */
export function plainExerciseLines(
    steps: readonly StructuredStepDetail[], sessionChoices: readonly StepChoiceDetail[],
    { entries = { status: 'complete' }, contexts }: PlainExerciseOptions = {},
): string[] {
    const exercises = steps.map(step => withoutAuthoredRefs(exportExercise(step, entries)));
    const choices = choiceIndexOf({ exercises, sessionChoices: [...sessionChoices] });
    const setLog = setLogLine({ structuredEntries: entries });
    const session = sessionChoices.length > 0
        ? ['Session choices', ...choiceLines(sessionChoices, plain).map(line => `  ${line}`)] : [];
    const complete = entries.status === 'complete';
    return [...(setLog ? [setLog] : []), ...session, ...exercises.flatMap(exercise => {
        const [heading, ...detail] = exerciseLines(exercise, choices, complete, plain, true, contexts?.get(exercise.stepId));
        return [heading.replace(/^## /, ''), ...detail.map(line => `  ${line}`)];
    })];
}

/** Renders a completed workout as a Markdown session report for an external AI coach. */
export function formatCompletedWorkoutMarkdown(
    view: CompletedWorkoutView,
    exportedAt: string,
    responses?: CompletedWorkoutResponsesInput,
    identities?: ReadonlySet<string>,
): string {
    const report = exportCompletedWorkoutToJson(view, exportedAt, responses);
    const hidden = collectIdentityValues({ view, responses });
    if (identities) {
        for (const id of identities) {
            if (id.length > 0) hidden.add(id);
        }
    }
    if (view.garmin?.activityId) hidden.add(view.garmin.activityId);
    if (view.structured?.execution?.executionId) hidden.add(view.structured.execution.executionId);
    // The occurrence id is kept only as the trailing `ref:` line (escaped, not redacted).
    if (report.performedOccurrenceId) hidden.add(report.performedOccurrenceId);
    const safe = makeSafeText(hidden);

    const choices = choiceIndexOf(report);
    const lines = [headerLine(report, safe), summaryLine(report, safe)];
    if (report.session?.note) lines.push(`note: ${safe(report.session.note)}`);
    const setLog = setLogLine(report);
    if (setLog) lines.push(setLog);
    if (report.sessionChoices && report.sessionChoices.length > 0) {
        lines.push('', '## Session choices', ...choiceLines(report.sessionChoices, safe));
    }
    const logComplete = report.structuredEntries?.status === 'complete';
    for (const exercise of report.exercises) lines.push('', ...exerciseLines(exercise, choices, logComplete, safe));
    if (report.providerActivity || report.exercises.length === 0) lines.push('');
    if (report.providerActivity) lines.push(garminLine(report.providerActivity));
    if (report.exercises.length === 0) lines.push(structuredLogLine(view, report, safe));
    const responseBlock = responseLines(report, safe);
    if (responseBlock.length > 0) lines.push('', ...responseBlock);
    const missing = missingLine(report, safe);
    if (missing) lines.push('', missing);
    lines.push('', `ref: ${text(report.performedOccurrenceId)}`);
    return `${lines.join('\n')}\n`;
}
