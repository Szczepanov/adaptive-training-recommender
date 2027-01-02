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

/** The athlete's own moves: each goes to the plan governing the day the session is on. */
export function usePlanMoves({ today, days, fixedActivities, startedKeys, persist }: PlanMovesInput) {
    const [announcement, setAnnouncement] = useState('');
    const [focusSessionId, setFocusSessionId] = useState<string | null>(null);
    const isSaving = useRef(false);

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
        if (isSaving.current) return 'Another move is still being saved.';
        isSaving.current = true;
        setAnnouncement('');
        const title = source.plan.sessions.find(item => item.id === move.sessionId)?.title ?? 'Session';
        const focusOn = (date: string) => setFocusSessionId(sessionKey({ date, session: { id: move.sessionId } }));
        try {
            await persist(source, plan.assignments);
            setAnnouncement(move.toDate === move.fromDate ? `${title}: new order saved.` : `${title} moved to ${longDayLabel(move.toDate)}.`);
            focusOn(move.toDate);
            return null;
        } catch (error: unknown) {
            // After a race the week was reloaded. Otherwise the caller still holds the choice and the focus.
            if (error instanceof PlacementChangedError || error instanceof SessionStartedError) focusOn(move.fromDate);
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
        announce: setAnnouncement,
        focusSessionId,
        onFocused: () => setFocusSessionId(null),
    };
    return { moves, announcement };
}
