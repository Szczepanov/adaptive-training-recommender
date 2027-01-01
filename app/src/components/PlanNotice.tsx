import { useEffect, useRef, useState } from 'react';
import { listRecentChanges } from '../coaching/grantService';
import type { CoachChangeArea, CoachChangeWithId } from '../coaching/models';
import { planShiftService, type ShiftNotice, type ShiftOutcome } from '../planShift/planShiftService';
import { missedAnswerKey } from '../planShift/shiftState';
import type { ActiveExternalPlan } from '../services/activeExternalPlanService';
import { addDaysToLocalDateString } from '../utils/localDate';
import { dismissPlanNotice, isPlanNoticeDismissed, rememberNotDone, sessionsNotDone } from '../utils/planNoticeStorage';
import './PlanNotice.css';

const COACH_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;
const AREA_TEXT: Record<CoachChangeArea, string> = {
  goals: 'goals', setup: 'training setup', maxes: 'maxes', plan: 'plan', schedule: 'schedule',
};

export interface PlanChanges {
  hasCoach: boolean;
  shift: ShiftOutcome | null;
  /** A session could not start because the plan had changed on another device. */
  planJustChanged: boolean;
  /** The plan or an answer changed: check again and reload the day. */
  onChanged: () => void;
}

interface PlanNoticeProps {
  userId: string;
  date: string;
  activePlan: ActiveExternalPlan | null;
  changes: PlanChanges;
}

const dayName = (date: string): string =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** "Monday", "Monday and Tuesday": days of the sessions that were missed, each named once. */
function dayList(dates: readonly string[]): string {
  const names = [...new Set([...dates].sort())].map(dayName);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The one line on Home about coach changes, moved sessions, open questions and a paused plan. */
export function PlanNotice({ userId, date, activePlan, changes }: PlanNoticeProps) {
  const { hasCoach, shift, planJustChanged, onChanged } = changes;
  const [moved, setMoved] = useState<ShiftNotice | null>(null);
  const [coachChange, setCoachChange] = useState<CoachChangeWithId | null>(null);
  const [restartOn, setRestartOn] = useState(date);
  const [asked, setAsked] = useState<Extract<ShiftOutcome, { kind: 'confirm' }> | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    let isCurrent = true;
    setMoved(null);
    if (activePlan?.placement) {
      planShiftService.getShiftNotice(userId, activePlan, date)
        .then(notice => { if (isCurrent && notice && !isPlanNoticeDismissed(userId, notice.id)) setMoved(notice); })
        .catch(() => { /* The plan itself is already correct; only the explanation is missing. */ });
    }
    return () => { isCurrent = false; };
  }, [userId, activePlan, date]);

  useEffect(() => {
    let isCurrent = true;
    setCoachChange(null);
    if (hasCoach) {
      void listRecentChanges(userId, 1).then(state => {
        const [latest] = state.status === 'AVAILABLE' ? state.data : [];
        const isRecent = latest && Date.now() - latest.createdAt.toMillis() < COACH_NOTICE_MS;
        if (isCurrent && isRecent && !isPlanNoticeDismissed(userId, latest.id)) setCoachChange(latest);
      }).catch(() => { /* Also listed in Preferences; not worth an error on Home. */ });
    }
    return () => { isCurrent = false; };
  }, [userId, hasCoach, activePlan]);

  const save = async (action: () => Promise<ShiftOutcome | void>, isRestart = false) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setIsBusy(true);
    setError(null);
    try {
      const outcome = await action();
      if (outcome?.kind === 'not_checked') throw new Error('not checked');
      if (outcome?.kind === 'paused') {
        setError(outcome.reason === 'event'
          ? 'Your sessions no longer fit before your event from that date. Choose an earlier date, or edit your plan.'
          : 'Your sessions no longer fit in the plan from that date. Choose an earlier date, or edit your plan.');
        return;
      }
      if (isRestart && outcome?.kind === 'confirm') {
        setAsked(outcome);
        return;
      }
      onChanged();
    } catch {
      setError('That could not be saved. Your plan may have changed. Reload and try again.');
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const restart = () => planShiftService.restartPlan(userId, date, restartOn, { notDone: sessionsNotDone(userId) });
  /** A question raised by Restart continues the restart; any other answer just checks again. */
  const answer = (record: () => Promise<void> | void) => void save(async () => {
    await record();
    if (!asked) return;
    setAsked(null);
    return restart();
  }, asked !== null);
  const question = asked ?? (shift?.kind === 'confirm' ? shift : null);

  const errorLine = error && <p className="plan-notice-error" role="alert">{error}</p>;

  if (question) {
    const [session] = question.sessions;
    return (
      <section className="plan-notice" aria-label="Plan update">
        <p>Did you do {session.title} on {dayName(session.date)}?</p>
        <div className="plan-notice-actions">
          <button type="button" disabled={isBusy} onClick={() => answer(() =>
            planShiftService.markDone(userId, date, session.sessionId, session.date))}>Yes</button>
          <button type="button" disabled={isBusy} onClick={() => answer(() =>
            rememberNotDone(userId, missedAnswerKey(session.sessionId, session.date)))}>No</button>
        </div>
        {errorLine}
      </section>
    );
  }

  if (shift?.kind === 'paused') {
    return (
      <section className="plan-notice" aria-label="Plan update">
        {hasCoach ? <p>Your plan is paused. Your coach will restart it.</p> : (
          <>
            <p>Your plan is paused because sessions were missed. Choose when to start again.</p>
            <div className="plan-notice-actions">
              <label>Restart from{' '}
                <input type="date" value={restartOn} min={date} max={addDaysToLocalDateString(date, 60)}
                  onChange={event => setRestartOn(event.target.value)} />
              </label>
              <button type="button" disabled={isBusy || !restartOn} onClick={() => void save(restart, true)}>Restart</button>
            </div>
          </>
        )}
        {errorLine}
      </section>
    );
  }

  if (moved) {
    return (
      <section className="plan-notice" aria-label="Plan update">
        <p role="status">{dayList(moved.missed.map(item => item.date))} {new Set(moved.missed.map(item => item.date)).size > 1 ? 'were' : 'was'} missed, so your plan moved.</p>
        <div className="plan-notice-actions">
          {moved.missed.map(item => (
            <button key={item.sessionId} type="button" disabled={isBusy}
              onClick={() => void save(() => planShiftService.undoShift(userId, date, [item.sessionId], sessionsNotDone(userId)))}>
              {moved.missed.length === 1 ? 'I did it' : `I did ${item.title} (${dayName(item.date)})`}
            </button>
          ))}
          <button type="button" className="plan-notice-dismiss" disabled={isBusy}
            onClick={() => { dismissPlanNotice(userId, moved.id); setMoved(null); }}>Dismiss</button>
        </div>
        {errorLine}
      </section>
    );
  }

  if (planJustChanged) {
    return <section className="plan-notice" aria-label="Plan update"><p role="alert">Your plan just changed. Here are the new dates.</p></section>;
  }

  if (coachChange) {
    return (
      <section className="plan-notice" aria-label="Plan update">
        <p role="status">Your coach updated your {AREA_TEXT[coachChange.area]}.</p>
        <div className="plan-notice-actions">
          <button type="button" className="plan-notice-dismiss"
            onClick={() => { dismissPlanNotice(userId, coachChange.id); setCoachChange(null); }}>Dismiss</button>
        </div>
      </section>
    );
  }

  return null;
}
