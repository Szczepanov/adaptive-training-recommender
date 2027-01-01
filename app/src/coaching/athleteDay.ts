/** What an athlete's app settles before it shows the day: is there a coach, and did the plan move. */
import type { ShiftOutcome } from '../planShift/planShiftService';
import { resolvePlanningAuthorityMode } from '../ledger/planningAuthorityMode';
import { preferencesService } from '../services/preferencesService';
import { sessionsNotDone } from '../utils/planNoticeStorage';
import { listActiveGrants } from './grantService';

/** Home opens with the stored dates when the check takes longer than this. */
export const SHIFT_TIMEOUT_MS = 5_000;

const NOT_CHECKED: ShiftOutcome = { kind: 'not_checked' };

function withTimeout<T>(work: Promise<T>, fallback: T, ms = SHIFT_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Null when it could not be read: the app then behaves as it does without a coach. */
export function readHasCoach(userId: string): Promise<boolean | null> {
  const read = listActiveGrants(userId)
    .then(state => state.status === 'AVAILABLE' ? state.data.length > 0 : state.status === 'MISSING' ? false : null)
    .catch(() => null);
  return withTimeout<boolean | null>(read, null);
}

async function shiftPlan(userId: string, today: string): Promise<ShiftOutcome> {
  if (!navigator.onLine) return NOT_CHECKED;
  const preferences = await preferencesService.getPreferences(userId);
  if (resolvePlanningAuthorityMode(preferences) !== 'ledger') return { kind: 'none' };
  const { planShiftService } = await import('../planShift/planShiftService');
  return planShiftService.run(userId, today, sessionsNotDone(userId));
}

export interface DailyShift {
  /**
   * Runs the automatic shift once per day and remembers the answer. A failed or unfinished check
   * is tried again on the next call. `onLate` reports a result that came after the time limit.
   * Null, and nothing runs, while a session is in progress.
   */
  run(userId: string, today: string, onLate: (outcome: ShiftOutcome) => void): Promise<ShiftOutcome | null>;
  /** True when a session has just ended and a check was skipped during it, so it is due now. */
  setSessionRunning(isRunning: boolean): boolean;
  /** Forgets the answer, because the plan or the athlete's answers have changed. */
  reset(): void;
}

export function createDailyShift(shift: (userId: string, today: string) => Promise<ShiftOutcome> = shiftPlan): DailyShift {
  let current: { key: string; result: Promise<ShiftOutcome> } | null = null;
  let isSessionRunning = false;
  let wasSkipped = false;

  return {
    reset() { current = null; },
    setSessionRunning(isRunning) {
      isSessionRunning = isRunning;
      const isDue = !isRunning && wasSkipped;
      if (isDue) wasSkipped = false;
      return isDue;
    },
    async run(userId, today, onLate) {
      wasSkipped = isSessionRunning;
      if (isSessionRunning) return null;
      const key = `${userId}:${today}`;
      if (current?.key === key) return withTimeout(current.result, NOT_CHECKED);
      const attempt = {
        key,
        result: shift(userId, today).catch((error: unknown) => {
          console.warn('The automatic plan shift did not finish:', error instanceof Error ? error.name : 'unknown error');
          return NOT_CHECKED;
        }),
      };
      current = attempt;
      let isLate = false;
      void attempt.result.then(outcome => {
        if (current !== attempt) return;
        if (outcome.kind === 'not_checked') current = null;
        else if (isLate) onLate(outcome);
      });
      return withTimeout(attempt.result.then(outcome => ({ outcome, late: false })), { outcome: NOT_CHECKED, late: true })
        .then(({ outcome, late }) => { isLate = late; return outcome; });
    },
  };
}
