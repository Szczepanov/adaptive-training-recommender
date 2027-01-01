/**
 * The plan schedule for the ledger export. Stored placement overlays record only departures, so
 * upcoming and untouched sessions come from the same governed-day resolver the Plan view uses.
 * Read-only; returns narrow structural rows so `ledger/` never imports the engine.
 */
import { governedPlacedSessions, governedRestDates, activeExternalPlanService, type ActiveExternalPlan, type GovernedPlanDay } from './activeExternalPlanService';
import { externalPlanService } from './externalPlanService';
import { fixedActivityService } from './fixedActivityService';
import type { PlacedSession } from '../engine/externalPlacement';
import type { ExternalPlanSession, ExternalPrescriptionStep, FixedActivity } from '../engine/models';
import type { PlannedSessionInput } from '../ledger/export/inputs';
import type { LedgerPurpose, LedgerState } from '../ledger/export/schema';
import { PLACEMENT_FORWARD_DAYS, warsawDateOf } from '../ledger/export/window';
import { worstState } from '../ledger/export/ledgerValue';
import { stepTiming } from '../sessions/externalStepTiming';
import type { SessionDefinition, SessionStep } from '../sessions/models';
import { stepName } from '../sessions/stepDisplay';
import { plannedDoseText } from '../training-occurrence/completedWorkoutMarkdown';
import { prescriptionContexts } from '../training-occurrence/prescriptionContext';
import { buildStructuredStepDetails } from '../training-occurrence/structuredSetDetail';
import { addDaysToLocalDateString } from '../utils/localDate';

export interface PlannedScheduleRead {
    data: PlannedSessionInput[];
    state: LedgerState;
    reason?: string;
}

function remarks(step: SessionStep): string[] {
    return [
        step.notes?.trim() ? `note: ${step.notes}` : '',
        step.stopConditions?.length ? `stop if: ${step.stopConditions.join(', ')}` : '',
    ].filter(Boolean);
}

/** `Name: 4×5 @ 117.5 kg, RPE 7, rest 180 s (warm-up); note: …; stop if: …` per exercise step;
 *  any other step appears only when it has a note or a stop condition. */
function prescriptionLines(definition: SessionDefinition): string[] {
    const contexts = prescriptionContexts(definition);
    const details = new Map(buildStructuredStepDetails(definition, [], []).map(detail => [detail.stepId, detail]));
    return definition.blocks.flatMap(block => block.steps.flatMap(step => {
        const detail = details.get(step.id);
        const notes = remarks(step);
        if (!detail) return notes.length ? [[`${stepName(step)} (${step.kind} step)`, ...notes].join('; ')] : [];
        const marks = [block.role === 'warmup' ? 'warm-up' : '', detail.isOptional ? 'optional' : ''].filter(Boolean);
        const dose = plannedDoseText(detail.prescribed, contexts.get(step.id));
        return [[`${detail.title}: ${dose}${marks.length ? ` (${marks.join(', ')})` : ''}`, ...notes].join('; ')];
    }));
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

/** Per overlay: sessions whose date the coach or the automatic shift set; null when unreadable. */
type SetByOthers = ReadonlyMap<string, ReadonlySet<string> | null>;
const overlayKey = ({ plan }: ActiveExternalPlan): string => `${plan.planId}@${plan.revision}`;

/** ADR-0055 attribution. Plans without metadata read as they always did: the athlete's changes. */
async function readSetByOthers(userId: string, days: readonly GovernedPlanDay[]): Promise<SetByOthers> {
    const plans = new Map(days.flatMap(day => day.active?.placement ? [[overlayKey(day.active), day.active.placement] as const] : []));
    return new Map(await Promise.all([...plans].map(async ([key, placement]) => {
        try {
            const meta = await externalPlanService.getPlacementMeta(userId, placement);
            return [key, new Set(Object.keys(meta?.setBy ?? {}))] as const;
        } catch {
            return [key, null] as const;
        }
    })));
}

function sessionRow(active: ActiveExternalPlan, placed: PlacedSession, setByOthers: SetByOthers): PlannedSessionInput {
    const { session } = placed;
    const { revision, planId } = active.plan;
    // `superseded` assignments are written by a plan import, not by the athlete.
    const changed = active.placement?.assignments.some(
        item => item.sessionId === session.id && item.status !== 'superseded') ?? false;
    const others = setByOthers.get(overlayKey(active));
    const isUnknown = active.placementOverlayInvalid || (changed && others === null);
    return {
        kind: 'session', planId, revision, sessionId: session.id, date: placed.date, status: placed.status,
        ...(isUnknown ? {} : { changedByAthlete: changed && !others?.has(session.id) }),
        title: session.title, priority: session.priority,
        modality: session.gating.modality, intensity: session.gating.intensity,
        durationMin: session.gating.durationMin, durationMax: session.gating.durationMax,
        summary: summaryOf(session), prescription: linesOf(session), fallback: session.scaling?.fallback,
    };
}

function scheduleRows(days: readonly GovernedPlanDay[], setByOthers: SetByOthers): PlannedSessionInput[] {
    const sessions = days.flatMap(day => governedPlacedSessions([day]).map(placed => sessionRow(day.active!, placed, setByOthers)));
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
    return { data: scheduleRows(governed, await readSetByOthers(userId, governed)), state: worstState([overlayState, fixed.state]) };
}
