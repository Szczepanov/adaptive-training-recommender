import { PLACEMENT_REASON_NOTE_MAX, type PlacementReasonCode } from '../ledger/models';
import { PLACEMENT_REASON_OPTIONS } from './placementReason';

interface PlacementReasonPickerProps {
    code: PlacementReasonCode | '';
    note: string;
    onCodeChange: (code: PlacementReasonCode | '') => void;
    onNoteChange: (note: string) => void;
    disabled?: boolean;
}

/** Optional reason for dropping or moving an imported session; it goes into the ledger export. */
export function PlacementReasonPicker({ code, note, onCodeChange, onNoteChange, disabled }: PlacementReasonPickerProps) {
    return (
        <div className="external-week-reason">
            <label>
                <span>Reason (optional)</span>
                <select value={code} disabled={disabled} onChange={event => onCodeChange(event.target.value as PlacementReasonCode | '')}>
                    <option value="">No reason given</option>
                    {PLACEMENT_REASON_OPTIONS.map(option => (
                        <option key={option.code} value={option.code}>{option.label}</option>
                    ))}
                </select>
            </label>
            <label>
                <span>Note (optional)</span>
                <input
                    type="text"
                    value={note}
                    maxLength={PLACEMENT_REASON_NOTE_MAX}
                    disabled={disabled}
                    onChange={event => onNoteChange(event.target.value)}
                />
            </label>
        </div>
    );
}
