import { useState } from 'react';
import { missedAnswerKey } from '../../planShift/shiftState';
import { getLocalDateString } from '../../utils/localDate';
import { OFFLINE_MESSAGE } from './PlanErrors';
import { confirmDone, runRestart, type RestartQuestion, type RestartView } from './PlanRestartFlow';
import { dayLabel } from './PlanModel';
import { useCoachOnline } from './CoachOnline';

interface PlanRestartProps {
    athleteId: string;
    athleteName: string;
    coachUid: string;
    today: string;
    /** Called after every successful write, with what to tell the coach. */
    onSaved: (message: string) => void;
    onAccessError: (error: unknown) => void;
}

export function PlanRestart({ athleteId, athleteName, coachUid, today, onSaved, onAccessError }: PlanRestartProps) {
    const isOnline = useCoachOnline();
    const [startOn, setStartOn] = useState(today);
    const [notDone, setNotDone] = useState<ReadonlySet<string>>(new Set());
    const [questions, setQuestions] = useState<RestartQuestion[]>([]);
    const [message, setMessage] = useState<string | null>(null);
    const [isBusy, setBusy] = useState(false);
    const isDisabled = isBusy || !isOnline;

    const apply = (view: RestartView) => {
        setQuestions(view.kind === 'confirm' ? view.sessions : []);
        setMessage(view.kind === 'message' ? view.message : null);
        if (view.kind === 'denied') onAccessError(view.error);
        if (view.kind === 'done') onSaved(view.message);
    };

    const restart = async (answers: ReadonlySet<string>) => {
        setBusy(true);
        const now = getLocalDateString();
        apply(await runRestart(athleteId, now, startOn < now ? now : startOn, coachUid, answers));
        setBusy(false);
    };

    const answerDone = async (question: RestartQuestion) => {
        setBusy(true);
        const failed = await confirmDone(athleteId, getLocalDateString(), question, coachUid);
        if (failed) {
            apply(failed);
            setBusy(false);
            return;
        }
        onSaved(`Marked "${question.title}" as done.`);
        await restart(notDone);
    };

    const answerNotDone = async (question: RestartQuestion) => {
        const answers = new Set([...notDone, missedAnswerKey(question.sessionId, question.date)]);
        setNotDone(answers);
        await restart(answers);
    };

    return (
        <section className="plan-panel plan-paused" aria-label="Paused plan">
            <h3>Plan paused, needs you</h3>
            <p>Too much was missed to move it automatically. Restart {athleteName}’s plan from a date, or edit it.</p>
            <div className="plan-actions">
                <label>Restart from<input type="date" value={startOn} min={today} onChange={event => setStartOn(event.target.value)} /></label>
                <button type="button" className="plan-primary" disabled={isDisabled || !startOn} onClick={() => void restart(notDone)}>Restart plan</button>
            </div>
            {!isOnline && <p role="status">{OFFLINE_MESSAGE}</p>}
            {questions.map(question => (
                <div key={missedAnswerKey(question.sessionId, question.date)} className="plan-question">
                    <p>Did the athlete do {question.title} on {dayLabel(question.date)}?</p>
                    <div className="plan-actions">
                        <button type="button" disabled={isDisabled} onClick={() => void answerDone(question)}>Yes</button>
                        <button type="button" disabled={isDisabled} onClick={() => void answerNotDone(question)}>No</button>
                    </div>
                </div>
            ))}
            {message && <p role="alert">{message}</p>}
        </section>
    );
}
