import type { ReplacementProposal } from '../../engine/externalPlacement';
import type { PlacementReasonCode } from '../../ledger/models';
import { PlacementReasonPicker } from '../PlacementReasonPicker';
import { weekdayLabel } from './weekLabels';

export interface MissedSessionPanelProps {
    proposal: ReplacementProposal;
    today: string;
    reasonCode: PlacementReasonCode | '';
    reasonNote: string;
    onReasonCodeChange: (code: PlacementReasonCode | '') => void;
    onReasonNoteChange: (note: string) => void;
    onConfirm: () => void;
    onLeave: () => void;
    isChoosing: boolean;
    onChooseAnother: () => void;
    freeDates: readonly string[];
    onChooseDate: (date: string) => void;
}

/** The "Reschedule" / "Missed it" proposal. Nothing moves until the athlete confirms. */
export function MissedSessionPanel(props: MissedSessionPanelProps) {
    const { proposal, today, freeDates } = props;
    return (
        <section className="external-week-proposal" aria-label="Missed session proposal">
            <h4>{proposal.missedDate === today ? 'Reschedule session' : 'Missed session'}</h4>
            <p>{proposal.rationale}</p>
            <PlacementReasonPicker code={props.reasonCode} note={props.reasonNote}
                onCodeChange={props.onReasonCodeChange} onNoteChange={props.onReasonNoteChange} />
            <div className="external-week-proposal-actions">
                {proposal.outcome !== 'unresolved' && (
                    <button type="button" className="external-week-accept" onClick={props.onConfirm}>
                        {proposal.outcome === 'dropped' ? 'Drop it' : `Move to ${proposal.date}`}
                    </button>
                )}
                <button type="button" className="external-week-alt" onClick={props.onChooseAnother}>
                    Choose another day
                </button>
                <button type="button" className="external-week-cancel" onClick={props.onLeave}>
                    Leave it as is
                </button>
            </div>
            {props.isChoosing && (
                <div className="external-week-daypicker" role="group" aria-label="Pick a day">
                    {freeDates.map(date => (
                        <button key={date} type="button" onClick={() => props.onChooseDate(date)}>
                            {weekdayLabel(date)} {date}
                        </button>
                    ))}
                    {freeDates.length === 0 && <p className="external-week-empty">No free day left this week.</p>}
                </div>
            )}
        </section>
    );
}
