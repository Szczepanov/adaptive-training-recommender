import type { MovePlan, SessionMove } from '../../planShift/athleteMove';
import type { DayOrderedSession } from '../../planShift/dayOrder';

/** What the week needs to let the athlete move sessions. Without it the week is read-only. */
export interface WeekMoves {
    isMovable: (item: DayOrderedSession) => boolean;
    /** Validates without writing; drives drop feedback and the Move panel. */
    preview: (move: SessionMove) => MovePlan;
    /** Saves, and announces the result. Resolves to null on success, otherwise to why it did not save. */
    commit: (move: SessionMove) => Promise<string | null>;
    /** False while a save is pending, after announcing why. Ask before a drag or the Move panel. */
    canStart: () => boolean;
    announce: (message: string) => void;
    /** `sessionKey` of the card that takes focus once the week is shown again. */
    focusSessionId: string | null;
    onFocused: () => void;
}
