import { useRef, useState, type FormEvent } from 'react';
import { useOverlayDialog } from '../useOverlayDialog';

interface PlanDateDialogProps {
    title: string;
    confirmLabel: string;
    initialDate: string;
    min: string;
    onConfirm: (date: string) => void;
    onCancel: () => void;
}

/** Picks the date to move or copy a session to. */
export function PlanDateDialog({ title, confirmLabel, initialDate, min, onConfirm, onCancel }: PlanDateDialogProps) {
    const panelRef = useRef<HTMLFormElement>(null);
    const [date, setDate] = useState(initialDate < min ? min : initialDate);
    useOverlayDialog(true, panelRef, onCancel);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (date && date >= min) onConfirm(date);
    };
    return (
        <div className="plan-overlay">
            <form ref={panelRef} className="plan-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
                <h3>{title}</h3>
                <label>Date<input type="date" required value={date} min={min} onChange={event => setDate(event.target.value)} /></label>
                <div className="plan-actions">
                    <button type="button" onClick={onCancel}>Cancel</button>
                    <button type="submit" className="plan-primary">{confirmLabel}</button>
                </div>
            </form>
        </div>
    );
}
