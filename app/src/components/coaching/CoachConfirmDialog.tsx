import { useRef } from 'react';
import { useOverlayDialog } from '../useOverlayDialog';
import '../overlayContract.css';
import './Coaching.css';

interface CoachConfirmDialogProps {
    title: string;
    message: string;
    confirmLabel: string;
    disabled?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

export function CoachConfirmDialog({ title, message, confirmLabel, disabled, onConfirm, onCancel }: CoachConfirmDialogProps) {
    const panelRef = useRef<HTMLDivElement>(null);
    useOverlayDialog(true, panelRef, onCancel);
    return (
        <div className="coach-overlay overlay-viewport">
            <div ref={panelRef} className="coach-dialog overlay-panel" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
                <h2>{title}</h2>
                <p>{message}</p>
                <div className="coach-actions">
                    <button type="button" className="coach-button" onClick={onCancel}>Cancel</button>
                    <button type="button" className="coach-button danger" disabled={disabled} onClick={onConfirm}>{confirmLabel}</button>
                </div>
            </div>
        </div>
    );
}
