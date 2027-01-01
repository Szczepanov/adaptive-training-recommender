import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionDefinition } from '../../sessions/models';
import { relaxUnevidencedRequirements } from '../../sessions/compositionStamping';
import { validateSessionDefinition } from '../../sessions/validation';
import { withResolvedSummary } from '../../sessions/sessionDraft';
import { initialBlocks, SessionDefinitionForm, type SessionDefinitionFields } from './SessionDefinitionForm';
import { SessionDefinitionPreview } from './SessionDefinitionPreview';
import { type PreparedSessionLaunch, SessionDestinationSheet } from './SessionDestinationSheet';
import './ManualSessionBuilder.css';

function newId(prefix: string): string {
    return `${prefix}-${crypto.randomUUID()}`;
}

interface ManualSessionBuilderProps {
    onClose: () => void;
    onStartExecution: (session: PreparedSessionLaunch) => void;
    userId: string;
    /** A verified saved revision being edited or duplicated; never raw Firestore bytes. */
    initialDefinition?: SessionDefinition;
}

export const ManualSessionBuilder: React.FC<ManualSessionBuilderProps> = ({ userId, onClose, onStartExecution, initialDefinition }) => {
    const builderRef = useRef<HTMLDivElement>(null);
    const [baseDefinition] = useState(() => initialDefinition);
    const [definitionId] = useState(() => initialDefinition?.id ?? newId('manual'));
    const [revision] = useState(() => initialDefinition?.revision ?? 1);
    const [fields, setFields] = useState<SessionDefinitionFields>(() => {
        const initial = initialDefinition?.dominantModality;
        return {
            title: initialDefinition?.title ?? 'Custom workout',
            summary: initialDefinition?.summary ?? '',
            modality: initial === 'cycling' || initial === 'running' || initial === 'field' || initial === 'mobility' || initial === 'cross_training' || initial === 'strength'
                ? initial
                : 'strength',
            durationMin: initialDefinition?.duration?.min ?? 45,
            blocks: initialDefinition?.blocks ?? initialBlocks(),
        };
    });
    const { title, summary, modality, durationMin, blocks } = fields;
    const [showPreview, setShowPreview] = useState(false);
    const [showDestination, setShowDestination] = useState(false);
    const [validationError, setValidationError] = useState<string | null>(null);

    useEffect(() => {
        const viewport = window.visualViewport;
        const builder = builderRef.current;
        if (!builder) return;
        let focusTimer: number | undefined;
        const revealFocusedField = () => {
            if (!window.matchMedia('(max-width: 520px)').matches) return;
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !builder.contains(active)) return;
            const rect = active.getBoundingClientRect();
            const visibleTop = viewport?.offsetTop ?? 0;
            const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight);
            if (rect.top < visibleTop + 16 || rect.bottom > visibleBottom - 16) {
                active.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }
        };
        const scheduleFocusReveal = () => {
            window.clearTimeout(focusTimer);
            focusTimer = window.setTimeout(revealFocusedField, 250);
        };
        builder.addEventListener('focusin', scheduleFocusReveal);
        viewport?.addEventListener('resize', revealFocusedField);
        return () => {
            builder.removeEventListener('focusin', scheduleFocusReveal);
            viewport?.removeEventListener('resize', revealFocusedField);
            window.clearTimeout(focusTimer);
        };
    }, []);

    const definition = useMemo<SessionDefinition>(() => withResolvedSummary({
        ...baseDefinition,
        schemaVersion: 1,
        id: definitionId,
        revision,
        title: title.trim() || 'Custom workout',
        intent: baseDefinition && !['training', 'recovery'].includes(baseDefinition.intent)
            ? baseDefinition.intent
            : modality === 'mobility' ? 'recovery' : 'training',
        dominantModality: modality,
        duration: { min: durationMin, max: Math.max(durationMin, baseDefinition?.duration?.max ?? durationMin) },
        blocks,
        ...(baseDefinition?.movementComposition
            ? { movementComposition: relaxUnevidencedRequirements(baseDefinition.movementComposition, blocks) }
            : {}),
    }, summary), [baseDefinition, blocks, definitionId, durationMin, modality, revision, summary, title]);


    const review = () => {
        const result = validateSessionDefinition(definition);
        if (!result.ok) {
            setValidationError(result.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
            setShowPreview(false);
            return;
        }
        setValidationError(null);
        setShowPreview(true);
    };

    return (
        <div className="manual-session-builder" ref={builderRef}>
            <header className="builder-header">
                <div><h2>{baseDefinition ? `Edit template · revision ${revision}` : 'Build a session'}</h2><p>Choose a catalog movement when it exists; custom movements stay explicitly unresolved.</p></div>
                <button type="button" className="close-builder-btn" onClick={onClose} aria-label="Close builder">×</button>
            </header>


            <div className="builder-form">
                <SessionDefinitionForm value={fields} onChange={setFields} movementComposition={baseDefinition?.movementComposition} />
                {validationError && <pre className="destination-error-box" role="alert">{validationError}</pre>}
                <div className="builder-actions"><button type="button" className="save-and-proceed-btn" onClick={review}>Review session</button></div>
            </div>

            {showPreview && <SessionDefinitionPreview definition={definition} onChooseDestination={() => setShowDestination(true)} />}
            <SessionDestinationSheet userId={userId} definition={definition} isOpen={showDestination} onClose={() => setShowDestination(false)} onStartExecution={onStartExecution} onSaved={onClose} onOccurrenceCreated={onClose} />
        </div>
    );
};
