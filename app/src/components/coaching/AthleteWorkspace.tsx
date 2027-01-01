import { Suspense, lazy, useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { getGrantState, revokeGrant } from '../../coaching/grantService';
import { releaseRetainedReads } from '../../services/firestoreReadRetention';
import { getLocalDateString } from '../../utils/localDate';
import { AthleteSetup } from './AthleteSetup';
import { AthleteTraining } from './AthleteTraining';
import { useCoachSave } from './CoachArea';
import { CoachConfirmDialog } from './CoachConfirmDialog';
import { classifyCoachGrant, type CoachAccess } from './CoachGrantAccess';
import { useCoachOnline } from './CoachOnline';
import { COACH_TABS, nextCoachTab, type CoachTab } from './CoachTabs';
import './Coaching.css';

const AthletePlan = lazy(() => import('./AthletePlan').then(module => ({ default: module.AthletePlan })));

interface AthleteWorkspaceProps {
    athleteId: string;
    athleteName: string;
    coachUid: string;
    onClose: () => void;
    onDirtyChange?: (dirty: boolean) => void;
}

type Pending = { kind: 'tab'; tab: CoachTab } | { kind: 'close' } | { kind: 'end' };

const CONFIRMATIONS: Record<Pending['kind'], { title: string; message: string; confirmLabel: string }> = {
    tab: { title: 'Discard changes?', message: 'Your changes on this tab are not saved.', confirmLabel: 'Discard changes' },
    close: { title: 'Discard changes?', message: 'Your changes are not saved.', confirmLabel: 'Discard changes' },
    end: { title: 'End your access?', message: 'You will need a new invite to coach this athlete again. Unsaved changes are lost.', confirmLabel: 'End access' },
};

export function AthleteWorkspace({ athleteId, athleteName, coachUid, onClose, onDirtyChange }: AthleteWorkspaceProps) {
    const [access, setAccess] = useState<CoachAccess | 'checking'>('checking');
    const [attempt, setAttempt] = useState(0);
    const [tab, setTab] = useState<CoachTab>('setup');
    const [dirty, setDirty] = useState(false);
    const [pending, setPending] = useState<Pending | null>(null);
    const online = useCoachOnline();

    const readAccess = useCallback(async () => classifyCoachGrant(await getGrantState(athleteId, coachUid)), [athleteId, coachUid]);

    useEffect(() => {
        let cancelled = false;
        void readAccess().then(result => { if (!cancelled) setAccess(result); });
        return () => { cancelled = true; };
    }, [readAccess, attempt]);

    useEffect(() => () => releaseRetainedReads(), []);

    const handleAccessError = useCallback(() => {
        void readAccess().then(result => {
            if (result !== 'ended') return;
            releaseRetainedReads();
            setDirty(false);
            setPending(null);
            setAccess('ended');
        });
    }, [readAccess]);
    const ending = useCoachSave(handleAccessError);

    useEffect(() => {
        onDirtyChange?.(dirty);
        return () => onDirtyChange?.(false);
    }, [dirty, onDirtyChange]);
    useEffect(() => {
        if (!dirty || typeof window === 'undefined' || !window.addEventListener) return;
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    const openTab = (next: CoachTab) => {
        if (next === tab) return;
        if (dirty) setPending({ kind: 'tab', tab: next });
        else setTab(next);
    };

    const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
        const next = nextCoachTab(tab, event.key);
        if (!next) return;
        event.preventDefault();
        openTab(next);
        if (!dirty) document.getElementById(`coach-tab-${next}`)?.focus();
    };

    const endAccess = () => void ending.run(async () => {
        await revokeGrant(athleteId, coachUid);
        releaseRetainedReads();
        onClose();
    });

    const confirm = () => {
        const action = pending;
        setPending(null);
        if (!action) return;
        if (action.kind === 'end') return endAccess();
        setDirty(false);
        if (action.kind === 'tab') setTab(action.tab);
        else onClose();
    };

    const back = (
        <button type="button" className="coach-button" onClick={() => dirty ? setPending({ kind: 'close' }) : onClose()}>Back</button>
    );

    if (access !== 'active') {
        return (
            <main className="coach-screen">
                {back}
                {access === 'checking' && <p role="status">Checking access...</p>}
                {access === 'ended' && <h1>Access ended</h1>}
                {access === 'unknown' && (
                    <>
                        <p className="coach-error" role="alert">Could not check access. Try again.</p>
                        <button type="button" className="coach-button" onClick={() => { setAccess('checking'); setAttempt(current => current + 1); }}>Retry</button>
                    </>
                )}
            </main>
        );
    }

    const today = getLocalDateString();
    return (
        <main className="coach-screen">
            <div className="coach-bar">
                {back}
                <h1>Coaching: {athleteName}</h1>
                <button type="button" className="coach-button" disabled={!online || ending.saving} onClick={() => setPending({ kind: 'end' })}>End my access</button>
            </div>
            {ending.error && <p className="coach-error" role="alert">{ending.error}</p>}
            <div className="coach-tabs" role="tablist" aria-label="Athlete sections">
                {COACH_TABS.map(item => (
                    <button
                        key={item.id} id={`coach-tab-${item.id}`} type="button" role="tab" className="coach-tab"
                        aria-selected={tab === item.id} aria-controls="coach-tabpanel" tabIndex={tab === item.id ? 0 : -1}
                        onClick={() => openTab(item.id)} onKeyDown={onTabKey}
                    >
                        {item.label}
                    </button>
                ))}
            </div>
            <div id="coach-tabpanel" role="tabpanel" aria-labelledby={`coach-tab-${tab}`}>
                {tab === 'setup' && <AthleteSetup athleteId={athleteId} coachUid={coachUid} onAccessError={handleAccessError} onDirtyChange={setDirty} />}
                {tab === 'plan' && (
                    <Suspense fallback={<p role="status">Loading...</p>}>
                        <AthletePlan athleteId={athleteId} athleteName={athleteName} coachUid={coachUid} today={today} onAccessError={handleAccessError} onDirtyChange={setDirty} />
                    </Suspense>
                )}
                {tab === 'training' && <AthleteTraining athleteId={athleteId} today={today} onAccessError={handleAccessError} />}
            </div>
            {pending && (
                <CoachConfirmDialog {...CONFIRMATIONS[pending.kind]} onConfirm={confirm} onCancel={() => setPending(null)} />
            )}
        </main>
    );
}
