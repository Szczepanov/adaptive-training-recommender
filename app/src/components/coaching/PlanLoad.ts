/** Reads behind the athlete's Plan tab. Nothing is kept outside component state. */
import { coachingSettingsService, effectiveCoachingSettings } from '../../coaching/coachingSettingsService';
import { openPlanForEditing, type EditablePlan } from '../../coaching/planPublishing';
import { PlanRebaseError } from '../../planShift/rebasePlan';
import type { ShiftPauseReason } from '../../planShift/planShift';
import { decideShift, readShiftState, type ShiftState } from '../../planShift/shiftState';
import { deniedError, isAccessError } from './PlanErrors';

export type AthletePlanLoad =
    | { kind: 'ready'; state: ShiftState | null; paused: ShiftPauseReason | null }
    | { kind: 'error' }
    | { kind: 'denied'; error: unknown };

export async function loadAthletePlan(athleteId: string, today: string): Promise<AthletePlanLoad> {
    try {
        const [read, settings] = await Promise.all([
            readShiftState(athleteId, today, { askAboutActivities: false }), coachingSettingsService.getState(athleteId)]);
        if (settings.status === 'UNAVAILABLE') {
            return settings.retryable ? { kind: 'error' } : { kind: 'denied', error: deniedError() };
        }
        if (read.kind === 'incomplete') return { kind: 'error' };
        if (read.kind === 'no_plan') return { kind: 'ready', state: null, paused: null };
        const { autoShiftEnabled, trainingDays } = effectiveCoachingSettings(settings);
        const shift = autoShiftEnabled ? decideShift(read.state, trainingDays) : null;
        return { kind: 'ready', state: read.state, paused: shift?.kind === 'paused' ? shift.reason : null };
    } catch (error: unknown) {
        return isAccessError(error) ? { kind: 'denied', error } : { kind: 'error' };
    }
}

export type PlanOpen =
    | { kind: 'ready'; draft: EditablePlan }
    | { kind: 'error'; message: string }
    | { kind: 'denied'; error: unknown };

export async function openPlan(athleteId: string, today: string, options: { layOutMissed?: boolean } = {}): Promise<PlanOpen> {
    try {
        const result = await openPlanForEditing(athleteId, today, options);
        if (result.kind === 'ready') return result;
        return { kind: 'error', message: result.kind === 'no_plan' ? 'There is no current plan.' : 'Some of the plan could not be read. Try again.' };
    } catch (error: unknown) {
        if (isAccessError(error)) return { kind: 'denied', error };
        return { kind: 'error', message: error instanceof PlanRebaseError ? error.message : 'Could not open the plan. Try again.' };
    }
}
