import { useCallback, useEffect, useState } from 'react';
import { cancelInvite, inviteUrl } from '../../coaching/inviteService';
import { buildRoster, type RosterAthleteRow } from '../../coaching/rosterService';
import { releaseRetainedReads } from '../../services/firestoreReadRetention';
import { SCREEN_LABELS } from '../../types/navigation';
import { getLocalDateString } from '../../utils/localDate';
import { AthleteWorkspace } from './AthleteWorkspace';
import { useCoachArea, useCoachSave } from './CoachArea';
import { CoachInviteDialog } from './CoachInviteDialog';
import { useCoachOnline } from './CoachOnline';
import { CoachRosterView } from './CoachRosterView';
import './Coaching.css';

const HEADING = (SCREEN_LABELS as Record<string, string>).coach ?? 'My athletes';

interface CoachRosterScreenProps {
    userId: string;
    onOpen: (row: RosterAthleteRow) => void;
}

/** Mounted only while no athlete is open, so returning to it always reloads. */
function CoachRosterScreen({ userId, onOpen }: CoachRosterScreenProps) {
    const today = getLocalDateString();
    const load = useCallback(() => buildRoster(userId, today), [userId, today]);
    const roster = useCoachArea(load);
    const cancel = useCoachSave();
    const online = useCoachOnline();
    const [inviting, setInviting] = useState(false);
    const [copy, setCopy] = useState<{ message: string; url?: string } | null>(null);

    const copyLink = async (code: string) => {
        const url = inviteUrl(code, window.location.origin);
        try {
            await navigator.clipboard.writeText(url);
            setCopy({ message: 'Link copied.' });
        } catch {
            setCopy({ message: 'Copy was blocked. Copy the link below.', url });
        }
    };

    const closeInvite = () => {
        setInviting(false);
        setCopy(null);
        roster.retry();
    };

    const cancelRow = (code: string) => void cancel.run(async () => {
        await cancelInvite(code);
        roster.retry();
    });

    const invite = <button type="button" className="coach-button primary" onClick={() => setInviting(true)}>Invite athlete</button>;
    const rows = roster.state.status === 'ready' ? roster.state.data : null;

    return (
        <main className="coach-screen">
            <header className="coach-header">
                <h1>{HEADING}</h1>
                {rows !== null && rows.length > 0 && invite}
            </header>
            {roster.state.status === 'loading' && <p role="status">Loading...</p>}
            {roster.state.status === 'error' && (
                <>
                    <p className="coach-error" role="alert">Could not load your athletes. Try again.</p>
                    <button type="button" className="coach-button" onClick={roster.retry}>Retry</button>
                </>
            )}
            {rows !== null && rows.length === 0 && (
                <div className="coach-card">
                    <p>No athletes yet. Send an invite to start coaching.</p>
                    {invite}
                </div>
            )}
            {cancel.error && <p className="coach-error" role="alert">{cancel.error}</p>}
            {!inviting && copy && <p role="status">{copy.message}</p>}
            {!inviting && copy?.url && <input type="text" readOnly aria-label="Invite link" value={copy.url} />}
            {rows !== null && rows.length > 0 && (
                <CoachRosterView
                    rows={rows} today={today} online={online} onOpen={onOpen} onReload={roster.retry}
                    onCopy={code => void copyLink(code)} onCancel={row => cancelRow(row.code)}
                />
            )}
            {inviting && (
                <CoachInviteDialog
                    coachUid={userId} onClose={closeInvite} onCopy={code => void copyLink(code)}
                    copyStatus={copy ? `${copy.message}${copy.url ? ' Select the link above.' : ''}` : null}
                />
            )}
        </main>
    );
}

export function CoachHome({ userId, onDirtyChange }: { userId: string; onDirtyChange?: (dirty: boolean) => void }) {
    // Held in state only: an athlete id never goes into the URL or storage.
    const [athlete, setAthlete] = useState<{ id: string; name: string } | null>(null);
    const close = useCallback(() => setAthlete(null), []);
    // The list reads every athlete's schedule too; none of it stays open after leaving.
    useEffect(() => () => releaseRetainedReads(), []);

    if (!athlete) return <CoachRosterScreen userId={userId} onOpen={row => setAthlete({ id: row.athleteId, name: row.name })} />;
    return <AthleteWorkspace key={athlete.id} athleteId={athlete.id} athleteName={athlete.name} coachUid={userId} onClose={close} onDirtyChange={onDirtyChange} />;
}
