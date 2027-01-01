/**
 * The plan schedule for the ledger export. Stored placement overlays record only departures, so
 * upcoming and untouched sessions come from the same governed-day resolver the Plan view uses.
 * Read-only; returns narrow structural rows so `ledger/` never imports the engine.
 */
import { governedPlacedSessions, governedRestDates, activeExternalPlanService, type ActiveExternalPlan, type GovernedPlanDay } from './activeExternalPlanService';
import { fixedActivityService } from './fixedActivityService';
import type { PlacedSession } from '../engine/externalPlacement';
import type { ExternalPlanSession, ExternalPrescriptionStep, FixedActivity } from '../engine/models';
import type { PlannedSessionInput } from '../ledger/export/inputs';
import type { LedgerPurpose, LedgerState } from '../ledger/export/schema';
import { PLACEMENT_FORWARD_DAYS, warsawDateOf } from '../ledger/export/window';
import { worstState } from '../ledger/export/ledgerValue';
import { stepTiming } from '../sessions/externalStepTiming';
import type { SessionDefinition } from '../sessions/models';
import { plannedDoseText } from '../training-occurrence/completedWorkoutMarkdown';
import { prescriptionContexts } from '../training-occurrence/prescriptionContext';
import { buildStructuredStepDetails } from '../training-occurrence/structuredSetDetail';
import { addDaysToLocalDateString } from '../utils/localDate';

export interface PlannedScheduleRead {
    data: PlannedSessionInput[];
    state: LedgerState;
    reason?: string;
}

/** `Name: 4×5 @ 117.5 kg, RPE 7, rest 180 s (warm-up); note: …; stop if: …` per exercise step. */
function prescriptionLines(definition: SessionDefinition): string[] {
    const contexts = prescriptionContexts(definition);
    const authored = new Map(definition.blocks.flatMap(block => block.steps.map(step => [step.id, { block, step }] as const)));
    return buildStructuredStepDetails(definition, [], []).map(detail => {
        const { block, step } = authored.get(detail.stepId)!;
        const rounds = block.rounds === undefined ? ''
            : typeof block.rounds === 'number' ? String(block.rounds) : `${block.rounds.min}–${block.rounds.max}`;
        const marks = [
            block.role === 'warmup' ? 'warm-up' : '',
            detail.isOptional ? 'optional' : '',
            rounds ? `block rounds: ${rounds}` : '',
        ].filter(Boolean);
        return [
            `${detail.title}: ${plannedDoseText(detail.prescribed, contexts.get(detail.stepId))}${marks.length ? ` (${marks.join(', ')})` : ''}`,
            detail.prescribed.notes ? `note: ${detail.prescribed.notes}` : '',
            step.stopConditions?.length ? `stop if: ${step.stopConditions.join(', ')}` : '',
        ].filter(Boolean).join('; ');
    });
}

type StoredSession = PlacedSession['session'];

/** An `external-plan@1` step from its own authored fields; the session adapter would lose them. */
function flatStepLine(step: ExternalPrescriptionStep): string {
    // `stepTiming` leaves out a single set or repeat, which is still an authored dose.
    const single = [step.sets === 1 ? '1 set' : '', step.repeat === 1 ? '× 1' : ''].filter(Boolean).join(' · ');
    const dose = [stepTiming(step) ?? single, step.target ? `target: ${step.target}` : ''].filter(Boolean).join('; ');
    return [`${step.name}: ${dose || 'dose not specified'}`, step.notes ? `note: ${step.notes}` : '']
        .filter(Boolean).join('; ');
}

/** The executable content of any plan schema version; null when it cannot be formatted. */
function linesOf(session: StoredSession): string[] | null {
    try {
        if ('definition' in session) return prescriptionLines(session.definition);
        return ((session as ExternalPlanSession).prescription.steps ?? []).map(flatStepLine);
    } catch {
        return null;
    }
}

function summaryOf(session: StoredSession): string | undefined {
    return 'definition' in session ? session.definition?.summary : (session as ExternalPlanSession).prescription?.summary;
}

function sessionRow(active: ActiveExternalPlan, placed: PlacedSession): PlannedSessionInput {
    const { session } = placed;
    const { revision, planId } = active.plan;
    // `superseded` assignments are written by a plan import, not by the athlete.
    const changed = active.placement?.assignments.some(
        item => item.sessionId === session.id && item.status !== 'superseded') ?? false;
    return {
        kind: 'session', planId, revision, sessionId: session.id, date: placed.date, status: placed.status,
        ...(active.placementOverlayInvalid ? {} : { changedByAthlete: changed }),
        title: session.title, priority: session.priority,
        modality: session.gating.modality, intensity: session.gating.intensity,
        durationMin: session.gating.durationMin, durationMax: session.gating.durationMax,
        summary: summaryOf(session), prescription: linesOf(session), fallback: session.scaling?.fallback,
    };
}

function scheduleRows(days: readonly GovernedPlanDay[]): PlannedSessionInput[] {
    const sessions = days.flatMap(day => governedPlacedSessions([day]).map(placed => sessionRow(day.active!, placed)));
    const rests = new Set(governedRestDates(days));
    const restRows = days.filter(day => rests.has(day.date)).map(day => ({
        kind: 'rest' as const, planId: day.active!.plan.planId, revision: day.active!.plan.revision, date: day.date,
    }));
    // Date order, sessions before the rest directive of the same day.
    return [...sessions, ...restRows].sort((a, b) => a.date.localeCompare(b.date));
}

async function readFixed(userId: string, from: string, to: string): Promise<{ data: readonly FixedActivity[]; state: LedgerState }> {
    try {
        const result = await fixedActivityService.getActivitiesInRangeState(userId, from, to);
        if (result.status === 'AVAILABLE') return { data: result.data, state: 'measured' };
        return { data: [], state: result.status === 'INVALID' ? 'invalid' : 'unavailable' };
    } catch {
        return { data: [], state: 'unavailable' };
    }
}

export async function readPlannedSchedule(
    userId: string, asOfDate: string, purpose: LedgerPurpose, exportedAt: string,
): Promise<PlannedScheduleRead> {
    // The resolver knows only current placements, which cannot describe a past day's schedule.
    if ((warsawDateOf(exportedAt) ?? '') > asOfDate) return { data: [], state: 'unavailable', reason: 'as_of_date_in_past' };
    const forward = PLACEMENT_FORWARD_DAYS[purpose];
    const fixed = await readFixed(userId, asOfDate, addDaysToLocalDateString(asOfDate, forward));
    const days = await activeExternalPlanService.getGovernedPlanDays(
        userId, asOfDate, forward + 1, fixed.data, { failOnInvalidHeader: true, degradeInvalidPlacement: true },
    );
    if (days.status === 'INVALID') return { data: [], state: 'invalid' };
    if (days.status === 'UNAVAILABLE') return { data: [], state: 'unavailable' };
    const governed = days.status === 'AVAILABLE' ? days.data : [];
    const overlayState: LedgerState = governed.some(day => day.active?.placementOverlayInvalid) ? 'invalid' : 'measured';
    return { data: scheduleRows(governed), state: worstState([overlayState, fixed.state]) };
}
