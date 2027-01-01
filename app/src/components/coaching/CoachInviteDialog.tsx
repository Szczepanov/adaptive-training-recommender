import { useRef, useState } from 'react';
import { createInvite, inviteUrl } from '../../coaching/inviteService';
import { COACH_NAME_MAX_LENGTH } from '../../coaching/models';
import { useOverlayDialog } from '../useOverlayDialog';
import { useCoachSave } from './CoachArea';
import { formatCoachTimestamp } from './CoachDates';
import { CoachSaveBar } from './CoachSection';
import { useCoachOnline } from './CoachOnline';
import '../overlayContract.css';
import './Coaching.css';

interface CoachInviteDialogProps {
    coachUid: string;
    onClose: () => void;
    onCopy: (code: string) => void;
    copyStatus: string | null;
}

export function CoachInviteDialog({ coachUid, onClose, onCopy, copyStatus }: CoachInviteDialogProps) {
    const panelRef = useRef<HTMLDivElement>(null);
    const [name, setName] = useState('');
    const [invite, setInvite] = useState<{ code: string; expires: string } | null>(null);
    const online = useCoachOnline();
    const save = useCoachSave();
    useOverlayDialog(true, panelRef, onClose, 'input');

    const create = (event: { preventDefault(): void }) => {
        event.preventDefault();
        if (!name.trim() || !online) return;
        void save.run(async () => {
            const created = await createInvite(coachUid, name);
            setInvite({ code: created.code, expires: formatCoachTimestamp(created.expiresAt) });
        });
    };

    return (
        <div className="coach-overlay overlay-viewport">
            <div ref={panelRef} className="coach-dialog overlay-panel" role="dialog" aria-modal="true" aria-label="Invite athlete" tabIndex={-1}>
                <h2>Invite athlete</h2>
                {invite === null ? (
                    <form onSubmit={create}>
                        <label className="coach-field">
                            Your name, as the athlete will see it
                            <input type="text" value={name} maxLength={COACH_NAME_MAX_LENGTH} required onChange={event => setName(event.target.value)} />
                        </label>
                        <CoachSaveBar label="Create invite" disabled={!name.trim()} online={online} status={save} />
                    </form>
                ) : (
                    <>
                        <label className="coach-field">
                            Invite link
                            <input type="text" readOnly value={inviteUrl(invite.code, window.location.origin)} onFocus={event => event.target.select()} />
                        </label>
                        <p>Send it to your athlete. It works once and expires {invite.expires}.</p>
                        <button type="button" className="coach-button primary" onClick={() => onCopy(invite.code)}>Copy link</button>
                        {copyStatus && <p role="status">{copyStatus}</p>}
                    </>
                )}
                <button type="button" className="coach-button" onClick={onClose}>Close</button>
            </div>
        </div>
    );
}
