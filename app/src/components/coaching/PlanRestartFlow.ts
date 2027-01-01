/** "Restart from" for a paused plan, and the "did they do it?" questions it can raise. */
import { createCoachWriteContext } from '../../coaching/coachWrite';
import { PlacementChangedError, SessionStartedError } from '../../planShift/errors';
import { planShiftService, type ShiftOutcome } from '../../planShift/planShiftService';
import { isAccessError } from './PlanErrors';

export type RestartQuestion = Extract<ShiftOutcome, { kind: 'confirm' }>['sessions'][number];

export type RestartView =
    /** The plan was written or needs no writing: show the message and reload. */
    | { kind: 'done'; message: string }
    | { kind: 'confirm'; sessions: RestartQuestion[] }
    | { kind: 'message'; message: string }
    | { kind: 'denied'; error: unknown };

function describe(outcome: ShiftOutcome, startOn: string): RestartView {
    switch (outcome.kind) {
        case 'shifted': return { kind: 'done', message: `Plan restarted from ${startOn}.` };
        case 'none': return { kind: 'done', message: 'Nothing is missed, so nothing moved.' };
        case 'confirm': return { kind: 'confirm', sessions: outcome.sessions };
        case 'not_checked': return { kind: 'message', message: 'The plan could not be checked. Try again.' };
        case 'paused': {
            const reason = outcome.reason === 'event' ? 'A session would land on or after an event.'
                : outcome.reason === 'no_room' ? 'The remaining sessions do not fit after the plan’s last week.'
                    : 'Too many days have been missed.';
            return { kind: 'message', message: `${reason} Nothing moved. Choose another date or edit the plan.` };
        }
    }
}

function failure(error: unknown): RestartView {
    if (isAccessError(error)) return { kind: 'denied', error };
    if (error instanceof PlacementChangedError || error instanceof SessionStartedError) {
        return { kind: 'message', message: 'The plan changed. Try again.' };
    }
    return { kind: 'message', message: 'Could not save. Try again.' };
}

export async function runRestart(athleteId: string, today: string, startOn: string, coachUid: string,
    notDone: ReadonlySet<string>): Promise<RestartView> {
    try {
        const coach = createCoachWriteContext(coachUid, 'schedule', `Restarted the plan from ${startOn}`);
        return describe(await planShiftService.restartPlan(athleteId, today, startOn, { coach, notDone }), startOn);
    } catch (error: unknown) {
        return failure(error);
    }
}

/** Records one session as done. Returns null when saved. */
export async function confirmDone(athleteId: string, today: string, question: RestartQuestion, coachUid: string): Promise<RestartView | null> {
    try {
        const coach = createCoachWriteContext(coachUid, 'schedule', `Marked "${question.title}" on ${question.date} as done`);
        await planShiftService.markDone(athleteId, today, question.sessionId, question.date, coach);
        return null;
    } catch (error: unknown) {
        return failure(error);
    }
}
