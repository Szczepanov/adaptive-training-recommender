import { useRef, useState } from 'react';
import { PlacementChangedError, SessionStartedError, placementFailureMessage } from '../planShift/errors';
import type { ExternalPlacementAssignment, FixedActivity } from '../engine/models';
import { isMovable, planAthleteMove, type MovePlan, type SessionMove } from '../planShift/athleteMove';
import type { DayOrderedSession } from '../planShift/dayOrder';
import type { ActiveExternalPlan, GovernedPlanDay } from '../services/activeExternalPlanService';
import type { WeekMoves } from './planWeek/types';
import { longDayLabel, sessionKey } from './planWeek/weekLabels';

interface PlanMovesInput {
    today: string;
    days: readonly GovernedPlanDay[];
    fixedActivities: readonly FixedActivity[];
    /** `planId|sessionId` of sessions with an execution today. */
    startedKeys: ReadonlySet<string>;
    /** Saves to the overlay of the plan given and reloads; reports its own errors, then throws. */
    persist: (source: ActiveExternalPlan, assignments: ExternalPlacementAssignment[]) => Promise<void>;
}

const STILL_SAVING = 'Your last move is still being saved. Wait a moment before moving another session.';
const NOT_STARTED = 'The move you tried while it was saving did not start; try it again.';

/** The athlete's own moves: each goes to the plan governing the day the session is on. */
export function usePlanMoves({ today, days, fixedActivities, startedKeys, persist }: PlanMovesInput) {
    const [announcement, setAnnouncement] = useState('');
    const [focusSessionId, setFocusSessionId] = useState<string | null>(null);
    const isSaving = useRef(false);
    // Set when another move was tried during a save, so the result does not hide that it did not start.
    const wasRefused = useRef(false);

    const canStart = (): boolean => {
        if (!isSaving.current) return true;
        wasRefused.current = true;
        setAnnouncement(STILL_SAVING);
        return false;
    };
    const withNotice = (message: string): string => wasRefused.current ? `${message} ${NOT_STARTED}`.trim() : message;

    const planOn = (date: string): ActiveExternalPlan | null => days.find(day => day.date === date)?.active ?? null;

    const preview = (move: SessionMove): MovePlan => {
        const source = planOn(move.fromDate);
        return source ? planAthleteMove(source, move, { today, days, fixedActivities })
            : { kind: 'refused', message: 'That session cannot be moved.' };
    };

    const commit = async (move: SessionMove): Promise<string | null> => {
        const source = planOn(move.fromDate);
        const plan = preview(move);
        if (plan.kind === 'refused') {
            setAnnouncement(plan.message);
            return plan.message;
        }
        if (!source || plan.kind !== 'save') return null;
        if (!canStart()) return STILL_SAVING;
        isSaving.current = true;
        wasRefused.current = false;
        setAnnouncement('');
        const title = source.plan.sessions.find(item => item.id === move.sessionId)?.title ?? 'Session';
        const focusOn = (date: string) => setFocusSessionId(sessionKey({ date, session: { id: move.sessionId } }));
        try {
            await persist(source, plan.assignments);
            setAnnouncement(withNotice(move.toDate === move.fromDate ? `${title}: new order saved.` : `${title} moved to ${longDayLabel(move.toDate)}.`));
            focusOn(move.toDate);
            return null;
        } catch (error: unknown) {
            // After a race the week was reloaded. Otherwise the caller still holds the choice and the focus.
            if (error instanceof PlacementChangedError || error instanceof SessionStartedError) focusOn(move.fromDate);
            setAnnouncement(withNotice(''));
            return placementFailureMessage(error);
        } finally {
            isSaving.current = false;
        }
    };

    const moves: WeekMoves = {
        isMovable: (item: DayOrderedSession) => {
            const planId = planOn(item.date)?.plan.planId;
            return isMovable(item, today) && !startedKeys.has(`${planId}|${item.session.id}`);
        },
        preview,
        commit,
        canStart,
        announce: setAnnouncement,
        focusSessionId,
        onFocused: () => setFocusSessionId(null),
    };
    return { moves, announcement };
}
