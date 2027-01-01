import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DraftSessionInput } from '../../coaching/planDraft';
import type { ExternalSessionIntensity, ExternalSessionModality, ExternalSessionPriority } from '../../engine/models';
import type { SessionDefinition } from '../../sessions/models';
import { SessionDefinitionForm } from '../session/SessionDefinitionForm';
import { useOverlayDialog } from '../useOverlayDialog';
import { CoachConfirmDialog } from './CoachConfirmDialog';
import { sessionInput, type SessionValues } from './PlanSessionDraft';

const SPORTS: ExternalSessionModality[] = ['strength', 'running', 'cycling', 'swimming', 'field', 'mobility', 'cross_training'];
const INTENSITIES: ExternalSessionIntensity[] = ['recovery', 'easy', 'moderate', 'hard', 'max'];
const PRIORITIES: ExternalSessionPriority[] = ['key', 'supporting', 'optional'];
const label = (value: string): string => `${value[0].toUpperCase()}${value.slice(1).replace('_', ' ')}`;

interface PlanSessionDialogProps {
    heading: string;
    initial: SessionValues;
    baseDefinition?: SessionDefinition;
    earliest: string;
    onSave: (input: DraftSessionInput) => void;
    onCancel: () => void;
    onDirtyChange: (dirty: boolean) => void;
}

export function PlanSessionDialog({ heading, initial, baseDefinition, earliest, onSave, onCancel, onDirtyChange }: PlanSessionDialogProps) {
    const panelRef = useRef<HTMLFormElement>(null);
    const [start] = useState(initial);
    const [values, setValues] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [isConfirming, setConfirming] = useState(false);
    const isDirty = JSON.stringify(values) !== JSON.stringify(start);
    const requestCancel = () => { if (isDirty) setConfirming(true); else onCancel(); };
    useOverlayDialog(true, panelRef, requestCancel);
    const report = useRef(onDirtyChange);
    useEffect(() => { report.current = onDirtyChange; }, [onDirtyChange]);
    useEffect(() => { report.current(isDirty); }, [isDirty]);
    useEffect(() => () => report.current(false), []);

    const set = <K extends keyof SessionValues>(key: K, next: SessionValues[K]) => setValues(current => ({ ...current, [key]: next }));
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const result = sessionInput(values, start, baseDefinition, earliest);
        if ('error' in result) setError(result.error);
        else onSave(result.input);
    };

    return (
        <div className="plan-overlay">
            <form ref={panelRef} className="plan-dialog plan-session-dialog manual-session-builder" role="dialog" aria-modal="true" aria-label={heading} onSubmit={submit} noValidate>
                <h3>{heading}</h3>
                <div className="plan-grid">
                    <label>Date<input type="date" value={values.date} min={earliest} onChange={event => set('date', event.target.value)} /></label>
                    <label>Priority<select value={values.priority} onChange={event => set('priority', event.target.value as ExternalSessionPriority)}>
                        {PRIORITIES.map(item => <option key={item} value={item}>{label(item)}</option>)}
                    </select></label>
                    <label>Sport<select value={values.sport} onChange={event => set('sport', event.target.value as ExternalSessionModality)}>
                        {SPORTS.map(item => <option key={item} value={item}>{label(item)}</option>)}
                    </select></label>
                    <label>Intensity<select value={values.intensity} onChange={event => set('intensity', event.target.value as ExternalSessionIntensity)}>
                        {INTENSITIES.map(item => <option key={item} value={item}>{label(item)}</option>)}
                    </select></label>
                    <label>Shortest (min)<input type="number" min={1} value={values.durationMin || ''} onChange={event => set('durationMin', Number(event.target.value))} /></label>
                    <label>Longest (min)<input type="number" min={1} value={values.durationMax || ''} onChange={event => set('durationMax', Number(event.target.value))} /></label>
                </div>
                <div className="builder-form">
                    <SessionDefinitionForm value={values.fields} movementComposition={baseDefinition?.movementComposition} showSessionMeta={false}
                        onChange={next => setValues(current => ({ ...current, fields: typeof next === 'function' ? next(current.fields) : next }))} />
                </div>
                {error && <pre className="destination-error-box" role="alert">{error}</pre>}
                <div className="plan-actions plan-dialog-footer">
                    <button type="button" onClick={requestCancel}>Cancel</button>
                    <button type="submit" className="plan-primary">Save session</button>
                </div>
            </form>
            {isConfirming && <CoachConfirmDialog title="Discard session changes?" message="Your changes to this session will be lost."
                confirmLabel="Discard" onConfirm={onCancel} onCancel={() => setConfirming(false)} />}
        </div>
    );
}
