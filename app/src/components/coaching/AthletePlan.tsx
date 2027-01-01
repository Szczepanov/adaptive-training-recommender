import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditablePlan } from '../../coaching/planPublishing';
import { ExternalPlanImport } from '../ExternalPlanImport';
import { PlanEditor } from './PlanEditor';
import { loadAthletePlan, openPlan, type AthletePlanLoad } from './PlanLoad';
import { PlanOverview } from './PlanOverview';
import { PlanRestart } from './PlanRestart';
import './PlanEditor.css';

interface AthletePlanProps {
    athleteId: string;
    athleteName: string;
    coachUid: string;
    today: string;
    onAccessError: (error: unknown) => void;
    onDirtyChange: (dirty: boolean) => void;
}

type View =
    | { kind: 'overview' }
    | { kind: 'paste' }
    | { kind: 'editor'; draft: EditablePlan | null; key: number };

export function AthletePlan({ athleteId, athleteName, coachUid, today, onAccessError, onDirtyChange }: AthletePlanProps) {
    const [load, setLoad] = useState<AthletePlanLoad | null>(null);
    const [view, setView] = useState<View>({ kind: 'overview' });
    const [message, setMessage] = useState<string | null>(null);
    const [copyFallback, setCopyFallback] = useState<string | null>(null);
    const [isBusy, setBusy] = useState(false);
    const latest = useRef(0);
    const editorKey = useRef(0);
    const accessError = useRef(onAccessError);
    useEffect(() => { accessError.current = onAccessError; }, [onAccessError]);

    const reload = useCallback(async () => {
        const request = ++latest.current;
        const result = await loadAthletePlan(athleteId, today);
        if (request !== latest.current) return;
        // An incomplete read may hide a denial: the workspace checks the grant again.
        if (result.kind !== 'ready') accessError.current(result.kind === 'denied' ? result.error : null);
        setLoad(result);
    }, [athleteId, today]);

    useEffect(() => {
        void reload();
        return () => { latest.current += 1; };
    }, [reload]);

    const showEditor = (draft: EditablePlan | null) => {
        editorKey.current += 1;
        setView({ kind: 'editor', draft, key: editorKey.current });
        setMessage(null);
        setCopyFallback(null);
    };

    const edit = async () => {
        setBusy(true);
        const result = await openPlan(athleteId, today);
        setBusy(false);
        if (result.kind === 'ready') showEditor(result.draft);
        else if (result.kind === 'denied') onAccessError(result.error);
        else {
            onAccessError(null);
            setMessage(result.message);
        }
    };

    const copyJson = async () => {
        setBusy(true);
        setCopyFallback(null);
        // Current dates only: missed sessions are not laid out again in a copy.
        const result = await openPlan(athleteId, today, { layOutMissed: false });
        setBusy(false);
        if (result.kind === 'denied') return onAccessError(result.error);
        if (result.kind === 'error') return setMessage(result.message);
        const json = JSON.stringify(result.draft.plan, null, 2);
        try {
            await navigator.clipboard.writeText(json);
            setMessage('Plan JSON copied.');
        } catch {
            setCopyFallback(json);
            setMessage('Could not copy. Select the text below and copy it.');
        }
    };

    const backToOverview = (note: string | null) => {
        setView({ kind: 'overview' });
        setMessage(note);
        void reload();
    };

    if (view.kind === 'editor') {
        return (
            <>
                {message && <p role="alert">{message}</p>}
                <PlanEditor key={view.key} athleteId={athleteId} coachUid={coachUid} today={today} initialDraft={view.draft}
                    onPublished={() => backToOverview('Plan published.')} onClose={() => backToOverview(null)}
                    onReload={() => void edit()} onAccessError={onAccessError} onDirtyChange={onDirtyChange} />
            </>
        );
    }

    if (view.kind === 'paste') {
        return (
            <div className="plan-editor">
                <div className="plan-actions"><button type="button" onClick={() => backToOverview(null)}>Back to plan</button></div>
                <ExternalPlanImport userId={athleteId} coach={{ coachUid, onAccessError }} onImported={() => void reload()} />
            </div>
        );
    }

    if (!load) return <p role="status">Loading the athlete’s plan…</p>;
    if (load.kind !== 'ready') {
        return (
            <div className="plan-editor">
                <p role="alert">The athlete’s plan could not be read.</p>
                <button type="button" onClick={() => { setLoad(null); void reload(); }}>Retry</button>
            </div>
        );
    }

    return (
        <div className="plan-editor">
            <div className="plan-actions">
                {load.state && <button type="button" className="plan-primary" disabled={isBusy} onClick={() => void edit()}>Edit plan</button>}
                <button type="button" className={load.state ? undefined : 'plan-primary'} onClick={() => showEditor(null)}>New plan</button>
                <button type="button" onClick={() => { setMessage(null); setView({ kind: 'paste' }); }}>Paste plan JSON</button>
                {load.state && <button type="button" disabled={isBusy} onClick={() => void copyJson()}>Copy plan JSON</button>}
            </div>
            {message && <p role="status">{message}</p>}
            {copyFallback && <textarea readOnly rows={10} aria-label="Plan JSON to copy" value={copyFallback} />}
            {load.paused && (
                <PlanRestart athleteId={athleteId} athleteName={athleteName} coachUid={coachUid} today={today} onAccessError={onAccessError}
                    onSaved={note => { setMessage(note); void reload(); }} />
            )}
            {load.state ? <PlanOverview state={load.state} today={today} /> : <p>{athleteName} has no current plan.</p>}
        </div>
    );
}
