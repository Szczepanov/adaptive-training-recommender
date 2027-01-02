/** Reads behind the athlete's Plan tab. Nothing is kept outside component state. */
import { coachingSettingsService, effectiveCoachingSettings } from '../../coaching/coachingSettingsService';
import { isSamePlan, openPlanForEditing, type EditablePlan } from '../../coaching/planPublishing';
import { PlanRebaseError } from '../../planShift/rebasePlan';
import { firstDayOf } from '../../services/preStartWindow';
import type { ShiftPauseReason } from '../../planShift/planShift';
import { decideShift, readShiftState, readUpcomingState, type ShiftState } from '../../planShift/shiftState';
import { deniedError, isAccessError } from './PlanErrors';

export type AthletePlanLoad =
    | {
        kind: 'ready';
        state: ShiftState | null;
        /** A newer version, or another plan, that the athlete does not see yet. */
        upcoming: { state: ShiftState; startsOn: string; isNewVersion: boolean } | null;
        /** Null while a newer version waits: it already decides what happens to missed sessions. */
        paused: ShiftPauseReason | null;
    }
    | { kind: 'error' }
    | { kind: 'denied'; error: unknown };

export async function loadAthletePlan(athleteId: string, today: string): Promise<AthletePlanLoad> {
    try {
        const [read, later, settings] = await Promise.all([
            readShiftState(athleteId, today, { askAboutActivities: false }), readUpcomingState(athleteId, today),
            coachingSettingsService.getState(athleteId)]);
        if (settings.status === 'UNAVAILABLE') {
            return settings.retryable ? { kind: 'error' } : { kind: 'denied', error: deniedError() };
        }
        if (read.kind === 'incomplete' || later.kind === 'incomplete') return { kind: 'error' };
        const state = read.kind === 'ready' ? read.state : null;
        const upcoming = later.kind === 'ready'
            ? { state: later.state, startsOn: firstDayOf(later.state.active.header), isNewVersion: isSamePlan(state, later.state) } : null;
        if (!state || upcoming?.isNewVersion) return { kind: 'ready', state, upcoming, paused: null };
        const { autoShiftEnabled, trainingDays } = effectiveCoachingSettings(settings);
        const shift = autoShiftEnabled ? decideShift(state, trainingDays) : null;
        return { kind: 'ready', state, upcoming, paused: shift?.kind === 'paused' ? shift.reason : null };
    } catch (error: unknown) {
        return isAccessError(error) ? { kind: 'denied', error } : { kind: 'error' };
    }
}

export type PlanOpen =
    | { kind: 'ready'; draft: EditablePlan }
    | { kind: 'error'; message: string }
    | { kind: 'denied'; error: unknown };

export async function openPlan(athleteId: string, today: string, options: { layOutMissed?: boolean; upcoming?: boolean } = {}): Promise<PlanOpen> {
    try {
        const result = await openPlanForEditing(athleteId, today, options);
        if (result.kind === 'ready') return result;
        return { kind: 'error', message: result.kind === 'no_plan' ? 'There is no current plan.' : 'Some of the plan could not be read. Try again.' };
    } catch (error: unknown) {
        if (isAccessError(error)) return { kind: 'denied', error };
        return { kind: 'error', message: error instanceof PlanRebaseError ? error.message : 'Could not open the plan. Try again.' };
    }
}
