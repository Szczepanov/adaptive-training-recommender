import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { occupiesDate } from '../../engine/externalPlacement';
import type { PlacementReasonCode } from '../../ledger/models';
import { sortDaySessions, type DayOrderedSession } from '../../planShift/dayOrder';
import '../overlayContract.css';
import { PlacementReasonPicker } from '../PlacementReasonPicker';
import { placementReasonFrom } from '../placementReason';
import { useOverlayDialog } from '../useOverlayDialog';
import type { WeekMoves } from './types';
import { longDayLabel } from './weekLabels';

export interface MoveSessionDialogProps {
    item: DayOrderedSession;
    /** Today and later dates shown. */
    dates: readonly string[];
    sessions: readonly DayOrderedSession[];
    moves: WeekMoves;
    onClose: () => void;
}

const othersOn = (sessions: readonly DayOrderedSession[], date: string, movedId: string): DayOrderedSession[] =>
    sortDaySessions(sessions.filter(item => item.date === date && item.session.id !== movedId && occupiesDate(item.status)));

export function MoveSessionDialog({ item, dates, sessions, moves, onClose }: MoveSessionDialogProps) {
    const panel = useRef<HTMLDivElement>(null);
    const [isSaving, setIsSaving] = useState(false);
    // Closing now would hide how the save ends, so Escape waits for it.
    useOverlayDialog(true, panel, isSaving ? undefined : onClose);
    const movedId = item.session.id;
    const currentIndex = sortDaySessions(sessions.filter(other => other.date === item.date && occupiesDate(other.status)))
        .findIndex(other => other.session.id === movedId);
    const [toDate, setToDate] = useState(item.date);
    const [position, setPosition] = useState(currentIndex);
    const [reasonCode, setReasonCode] = useState<PlacementReasonCode | ''>('');
    const [reasonNote, setReasonNote] = useState('');
    const [saveError, setSaveError] = useState<string | null>(null);
    const others = othersOn(sessions, toDate, movedId);
    const isDateChange = toDate !== item.date;
    const move = { sessionId: movedId, fromDate: item.date, toDate, position };
    const plan = moves.preview(move);

    const chooseDay = (date: string) => {
        setToDate(date);
        setPosition(date === item.date ? currentIndex : othersOn(sessions, date, movedId).length);
    };
    const save = async () => {
        const reason = isDateChange ? placementReasonFrom(reasonCode, reasonNote) : null;
        // A focused button that becomes disabled would drop focus out of the dialog.
        panel.current?.focus();
        setIsSaving(true);
        setSaveError(null);
        const error = await moves.commit({ ...move, reason });
        if (error === null) return onClose();
        setSaveError(error);
        setIsSaving(false);
    };

    return createPortal(
        <div className="external-week-dialog-backdrop overlay-viewport overlay-viewport--sheet">
            <div ref={panel} className="external-week-dialog overlay-panel" role="dialog" aria-modal="true" aria-labelledby="external-week-move-title" tabIndex={-1}>
                <h4 id="external-week-move-title">Move {item.session.title}</h4>
                <div className="external-week-field">
                    <label htmlFor="external-week-move-day">Day</label>
                    <select id="external-week-move-day" value={toDate} disabled={isSaving} onChange={event => chooseDay(event.target.value)}>
                        {dates.map(date => <option key={date} value={date}>{longDayLabel(date)}{date === item.date ? ' (now)' : ''}</option>)}
                    </select>
                </div>
                {others.length > 0 && (
                    <div className="external-week-field">
                        <label htmlFor="external-week-move-position">Position on that day</label>
                        <select id="external-week-move-position" value={position} disabled={isSaving} onChange={event => setPosition(Number(event.target.value))}>
                            <option value={0}>First</option>
                            {others.map((other, index) => <option key={other.session.id} value={index + 1}>After {other.session.title}</option>)}
                        </select>
                    </div>
                )}
                {isDateChange && (
                    <PlacementReasonPicker code={reasonCode} note={reasonNote} onCodeChange={setReasonCode} onNoteChange={setReasonNote} disabled={isSaving} />
                )}
                <p className="external-week-drop-message" aria-live="polite">{plan.kind === 'refused' ? plan.message : ''}</p>
                {saveError && <p className="external-week-error" role="alert">{saveError}</p>}
                <div className="external-week-proposal-actions">
                    <button type="button" className="external-week-accept" disabled={isSaving || plan.kind !== 'save'} onClick={save}>Save move</button>
                    <button type="button" className="external-week-cancel" disabled={isSaving} onClick={onClose}>Cancel</button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
