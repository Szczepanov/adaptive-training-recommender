import type { RosterAthleteRow, RosterInviteRow, RosterRow } from '../../coaching/rosterService';
import { formatCoachTimestamp } from './CoachDates';
import { coachRowLines } from './CoachRoster';

interface CoachRosterViewProps {
    rows: readonly RosterRow[];
    today: string;
    online: boolean;
    onOpen: (row: RosterAthleteRow) => void;
    onCopy: (code: string) => void;
    onCancel: (row: RosterInviteRow) => void;
    onReload: () => void;
}

export function CoachRosterView({ rows, today, online, onOpen, onCopy, onCancel, onReload }: CoachRosterViewProps) {
    return (
        <ul className="coach-roster">
            {rows.map(row => row.kind === 'athlete' ? (
                <li key={row.athleteId} className="coach-card">
                    {row.access === 'active'
                        ? <button type="button" className="coach-button primary" aria-label={`Open ${row.name}`} onClick={() => onOpen(row)}>{row.name}</button>
                        : <strong>{row.name}</strong>}
                    {coachRowLines(row, today).map(line => <p key={line}>{line}</p>)}
                    {row.access === 'unavailable' && <button type="button" className="coach-button" onClick={onReload}>Retry</button>}
                </li>
            ) : (
                <li key={row.code} className="coach-card">
                    <strong>Invite</strong>
                    <p>{row.expired ? 'Invite expired' : `Waiting, expires ${formatCoachTimestamp(row.expiresAt)}`}</p>
                    {/* The rules allow no change to an expired invite, so it has no actions. */}
                    {!row.expired && (
                        <div className="coach-actions">
                            <button type="button" className="coach-button" onClick={() => onCopy(row.code)}>Copy link</button>
                            <button type="button" className="coach-button" disabled={!online} onClick={() => onCancel(row)}>Cancel invite</button>
                        </div>
                    )}
                </li>
            ))}
        </ul>
    );
}
