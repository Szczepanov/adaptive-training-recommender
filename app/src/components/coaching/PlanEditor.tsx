import { useEffect, useRef, useState } from 'react';
import { addSession, canAddWeek, copySession, emptyPlan, moveSession, removeSession, sessionDate, updateSession } from '../../coaching/planDraft';
import { openNewPlan, type EditablePlan } from '../../coaching/planPublishing';
import { PlanRebaseError } from '../../planShift/rebasePlan';
import { planEndDate } from '../../services/activeExternalPlanService';
import { getLocalDateString } from '../../utils/localDate';
import type { ExternalPlanSessionV6, ExternalTrainingPlanV6 } from '../../sessions/externalPlanV6';
import { CoachConfirmDialog } from './CoachConfirmDialog';
import { PlanDateDialog } from './PlanDateDialog';
import { isAccessError, OFFLINE_MESSAGE } from './PlanErrors';
import { copyWeekFrom, copyWeekTargets, dayLabel, earliestDate, flaggedSessions, planWeeks, type NewPlanValues } from './PlanModel';
import { PlanNewForm } from './PlanNewForm';
import { publishDraft } from './PlanPublish';
import { PlanSessionDialog } from './PlanSessionDialog';
import { sessionValues, type SessionValues } from './PlanSessionDraft';
import { useCoachOnline } from './CoachOnline';
import { PlanWeek, type SessionAction } from './PlanWeek';
import './PlanEditor.css';

interface PlanEditorProps {
    athleteId: string;
    coachUid: string;
    today: string;
    /** Null starts a new plan. The draft is held in memory only. */
    initialDraft: EditablePlan | null;
    onPublished: () => void;
    onClose: () => void;
    /** Opens the stored plan again, dropping the draft of an existing plan. */
    onReload: () => void;
    onAccessError: (error: unknown) => void;
    onDirtyChange: (dirty: boolean) => void;
}

type Dialog =
    | { kind: 'session'; sessionId: string | null; initial: SessionValues }
    | { kind: 'move' | 'copy'; session: ExternalPlanSessionV6 }
    | { kind: 'discard'; then: 'close' | 'reload' };

interface Notice { message: string; canReload?: boolean }

export function PlanEditor({ athleteId, coachUid, today, initialDraft, onPublished, onClose, onReload, onAccessError, onDirtyChange }: PlanEditorProps) {
    const isOnline = useCoachOnline();
    const [draft, setDraft] = useState(initialDraft);
    const [hasChanges, setChanges] = useState(false);
    const [isSessionDirty, setSessionDirty] = useState(false);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [isBusy, setBusy] = useState(false);
    const isDirty = hasChanges || isSessionDirty;
    const report = useRef(onDirtyChange);
    useEffect(() => { report.current = onDirtyChange; }, [onDirtyChange]);
    useEffect(() => { report.current(isDirty); }, [isDirty]);
    useEffect(() => () => report.current(false), []);

    const create = async (values: NewPlanValues | null) => {
        setBusy(true);
        try {
            // A reload of a new plan keeps what was written and reads today's training again.
            const plan = values ? emptyPlan(values) : draft?.plan;
            if (plan) {
                setDraft(await openNewPlan(athleteId, getLocalDateString(), plan));
                setChanges(true);
                setNotice(null);
            }
        } catch (error: unknown) {
            if (isAccessError(error)) onAccessError(error);
            else setNotice({ message: 'Could not start the plan. Try again.' });
        }
        setBusy(false);
    };

    if (!draft) {
        return (
            <div className="plan-editor">
                {notice && <p role="alert">{notice.message}</p>}
                <PlanNewForm today={today} isBusy={isBusy} onCreate={values => void create(values)} onCancel={onClose} />
            </div>
        );
    }

    const { plan } = draft;
    const earliest = earliestDate(draft);
    const flagged = new Set(flaggedSessions(draft).map(session => session.id));
    const titlesOf = (ids: readonly string[]) => plan.sessions.filter(session => ids.includes(session.id))
        .map(session => `${session.title} (${dayLabel(sessionDate(plan, session))})`).join(', ');

    /** Applies one edit; a refused edit leaves the draft as it was. */
    const change = (edit: (current: ExternalTrainingPlanV6) => ExternalTrainingPlanV6) => {
        try {
            const next = edit(plan);
            setDraft({ ...draft, plan: next });
            setChanges(true);
            setNotice(null);
        } catch (error: unknown) {
            setNotice({ message: error instanceof PlanRebaseError || error instanceof Error ? error.message : 'Could not change the plan.' });
        }
        setDialog(null);
    };

    const onSession = (action: SessionAction, session: ExternalPlanSessionV6) => {
        if (action === 'remove') change(current => removeSession(current, session.id));
        else if (action === 'edit') setDialog({ kind: 'session', sessionId: session.id, initial: sessionValues(plan, session, earliest) });
        else setDialog({ kind: action, session });
    };

    const publish = async () => {
        setBusy(true);
        setNotice(null);
        const view = await publishDraft(athleteId, getLocalDateString(), draft, coachUid);
        setBusy(false);
        if (view.kind === 'published') {
            setChanges(false);
            report.current(false);
            onPublished();
        } else if (view.kind === 'denied') onAccessError(view.error);
        else {
            if (view.kind === 'started') setDraft(view.draft);
            setNotice({ message: view.message, canReload: view.kind === 'changed' });
        }
    };

    const reload = () => { if (initialDraft) onReload(); else void create(null); };
    const leave = (then: 'close' | 'reload') => {
        if (isDirty) setDialog({ kind: 'discard', then });
        else if (then === 'close') onClose();
        else reload();
    };
    const editing = dialog?.kind === 'session' && dialog.sessionId ? plan.sessions.find(item => item.id === dialog.sessionId) : undefined;

    return (
        <div className="plan-editor">
            <h3>{plan.title}</h3>
            <p>Starts for the athlete on {dayLabel(draft.effectiveFrom)}.</p>
            {draft.laidOut.length > 0 && <p className="plan-panel">Missed sessions were given new dates: {titlesOf(draft.laidOut)}.</p>}
            {draft.leftBehind.length > 0 && (
                <p className="plan-panel plan-warning" role="alert">
                    Missed sessions still on a past date: {titlesOf(draft.leftBehind)}. Move or remove them, or they will not be shown again.
                </p>
            )}
            {draft.otherPlanFrom && draft.otherPlanFrom <= planEndDate(plan) && (
                <p className="plan-panel plan-warning" role="alert">
                    Another plan starts on {draft.otherPlanFrom}. Publishing this one replaces it up to {planEndDate(plan)}.
                </p>
            )}
            {draft.unplaced.length > 0 && (
                <p className="plan-panel plan-warning" role="alert">
                    No free day was left in their week, so these sessions are not in this version: {draft.unplaced.join(', ')}. Add them again if they are still needed.
                </p>
            )}
            {planWeeks(plan).map(week => (
                <PlanWeek key={week.week} week={week} earliest={earliest} targets={copyWeekTargets(plan, week.week)}
                    locked={draft.locked} completed={draft.completed} flagged={flagged}
                    onAdd={date => setDialog({ kind: 'session', sessionId: null, initial: sessionValues(plan, null, date) })}
                    onSession={onSession}
                    onCopyWeek={toWeek => change(() => copyWeekFrom(draft, week.week, toWeek))} />
            ))}
            {canAddWeek(plan) && <button type="button" onClick={() => change(current => ({ ...current, weekCount: current.weekCount + 1 }))}>Add a week</button>}

            <div className="plan-footer">
                {notice && <p role="alert">{notice.message}</p>}
                {!isOnline && <p role="status">{OFFLINE_MESSAGE}</p>}
                <div className="plan-actions">
                    <button type="button" disabled={isBusy} onClick={() => leave('close')}>Cancel</button>
                    {notice?.canReload && <button type="button" disabled={isBusy} onClick={() => leave('reload')}>Reload</button>}
                    <button type="button" className="plan-primary" disabled={isBusy || !isOnline} onClick={() => void publish()}>
                        {isBusy ? 'Publishing…' : 'Publish'}
                    </button>
                </div>
            </div>

            {dialog?.kind === 'session' && (
                <PlanSessionDialog heading={dialog.sessionId ? 'Edit session' : 'Add session'} initial={dialog.initial}
                    baseDefinition={editing?.definition} earliest={earliest} onDirtyChange={setSessionDirty}
                    onCancel={() => setDialog(null)}
                    onSave={input => change(current => dialog.sessionId ? updateSession(current, dialog.sessionId, input) : addSession(current, input))} />
            )}
            {(dialog?.kind === 'move' || dialog?.kind === 'copy') && (
                <PlanDateDialog title={`${dialog.kind === 'move' ? 'Move' : 'Copy'} ${dialog.session.title}`}
                    confirmLabel={dialog.kind === 'move' ? 'Move' : 'Copy'} initialDate={sessionDate(plan, dialog.session)} min={earliest}
                    onCancel={() => setDialog(null)}
                    onConfirm={date => change(current => (dialog.kind === 'move' ? moveSession : copySession)(current, dialog.session.id, date))} />
            )}
            {dialog?.kind === 'discard' && (
                <CoachConfirmDialog title="Discard changes?" message="Your unpublished changes will be lost." confirmLabel="Discard"
                    onCancel={() => setDialog(null)}
                    onConfirm={() => { setDialog(null); if (dialog.then === 'close') onClose(); else reload(); }} />
            )}
        </div>
    );
}
