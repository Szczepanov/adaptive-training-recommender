import type { MovePlan, SessionMove } from '../../planShift/athleteMove';
import type { DayOrderedSession } from '../../planShift/dayOrder';

/** What the week needs to let the athlete move sessions. Without it the week is read-only. */
export interface WeekMoves {
    isMovable: (item: DayOrderedSession) => boolean;
    /** Validates without writing; drives drop feedback and the Move panel. */
    preview: (move: SessionMove) => MovePlan;
    /** Saves, and announces the result. Ignored while another move is being saved. */
    commit: (move: SessionMove) => Promise<void>;
    announce: (message: string) => void;
    /** The session whose Move button takes focus once the week is shown again. */
    focusSessionId: string | null;
    onFocused: () => void;
}
