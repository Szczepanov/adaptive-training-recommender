/** What the session dialog edits, and how it becomes a plan session. */
import { sessionDate, type DraftSessionInput } from '../../coaching/planDraft';
import type { ExternalSessionIntensity, ExternalSessionModality, ExternalSessionPriority } from '../../engine/models';
import { relaxUnevidencedRequirements } from '../../sessions/compositionStamping';
import type { ExternalPlanSessionV6, ExternalTrainingPlanV6 } from '../../sessions/externalPlanV6';
import type { SessionDefinition } from '../../sessions/models';
import { withResolvedSummary } from '../../sessions/sessionDraft';
import { validateSessionDefinition } from '../../sessions/validation';
import { initialBlocks, type SessionDefinitionFields } from '../session/SessionDefinitionForm';

export interface SessionValues {
    date: string;
    priority: ExternalSessionPriority;
    sport: ExternalSessionModality;
    intensity: ExternalSessionIntensity;
    durationMin: number;
    durationMax: number;
    fields: SessionDefinitionFields;
}

export function sessionValues(plan: ExternalTrainingPlanV6, session: ExternalPlanSessionV6 | null, date: string): SessionValues {
    const definition = session?.definition;
    return {
        date: session ? sessionDate(plan, session) : date,
        priority: session?.priority ?? 'supporting',
        sport: session?.gating.modality ?? 'strength',
        intensity: session?.gating.intensity ?? 'moderate',
        durationMin: session?.gating.durationMin ?? 45,
        durationMax: session?.gating.durationMax ?? 60,
        // Modality and duration fields are hidden here: sport and expected duration replace them.
        fields: {
            title: session?.title ?? '', summary: definition?.summary ?? '', modality: 'strength', durationMin: 45,
            blocks: definition?.blocks ?? initialBlocks(),
        },
    };
}

/** Keeps the stored definition untouched when nothing in it changed, so its reduced form survives. */
export function composeDefinition(values: SessionValues, initial: SessionValues, base: SessionDefinition | undefined): SessionDefinition {
    const isSportSame = values.sport === initial.sport;
    const isDurationSame = values.durationMin === initial.durationMin && values.durationMax === initial.durationMax;
    if (base && isSportSame && isDurationSame && JSON.stringify(values.fields) === JSON.stringify(initial.fields)) return base;
    const { title, summary, blocks } = values.fields;
    return withResolvedSummary({
        ...base,
        schemaVersion: 1,
        id: base?.id ?? `coach-${crypto.randomUUID()}`,
        revision: base?.revision ?? 1,
        title: title.trim(),
        intent: base && !['training', 'recovery'].includes(base.intent) ? base.intent : values.sport === 'mobility' ? 'recovery' : 'training',
        dominantModality: base && isSportSame ? base.dominantModality : values.sport,
        duration: base?.duration && isDurationSame ? base.duration : { min: values.durationMin, max: values.durationMax },
        blocks,
        ...(base?.movementComposition
            ? { movementComposition: relaxUnevidencedRequirements(base.movementComposition, blocks) }
            : {}),
    }, summary);
}

const isMinutes = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 1440;

export function sessionInput(values: SessionValues, initial: SessionValues, base: SessionDefinition | undefined,
    earliest: string): { input: DraftSessionInput } | { error: string } {
    if (!values.fields.title.trim()) return { error: 'Enter a session title.' };
    if (!values.date || values.date < earliest) return { error: `Choose a date on or after ${earliest}.` };
    if (!isMinutes(values.durationMin) || !isMinutes(values.durationMax) || values.durationMax < values.durationMin) {
        return { error: 'Enter the expected duration in minutes, with the maximum at least the minimum.' };
    }
    const definition = composeDefinition(values, initial, base);
    const checked = validateSessionDefinition(definition);
    if (!checked.ok) return { error: checked.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n') };
    const { title } = values.fields;
    const { date, priority, sport, intensity, durationMin, durationMax } = values;
    return { input: { title, date, priority, sport, intensity, durationMin, durationMax, definition } };
}
