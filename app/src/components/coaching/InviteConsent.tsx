import { useCallback, useState } from 'react';
import { InviteError, acceptInvite, readInvite, type InviteErrorCode } from '../../coaching/inviteService';
import { COACH_NAME_MAX_LENGTH, type CoachInviteWithCode } from '../../coaching/models';
import { useCoachArea } from './CoachArea';
import { CoachConsentScope } from './CoachConsentText';
import { COACH_INVITE_MESSAGES, coachInviteProblem } from './CoachInviteMessages';
import { useCoachOnline } from './CoachOnline';
import './Coaching.css';

interface InviteConsentProps {
    userId: string;
    code: string;
    onDone: (result: 'accepted' | 'declined') => void;
}

type Read = { problem: InviteErrorCode } | { problem: null; invite: CoachInviteWithCode };

export function InviteConsent({ userId, code, onDone }: InviteConsentProps) {
    const load = useCallback(async (): Promise<Read> => {
        const state = await readInvite(code);
        const problem = coachInviteProblem(state, userId, Date.now());
        if (problem === null && state.status === 'AVAILABLE') return { problem: null, invite: state.data };
        return { problem: problem ?? 'missing' };
    }, [code, userId]);
    const area = useCoachArea(load);
    const online = useCoachOnline();
    const [name, setName] = useState('');
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<InviteErrorCode | null>(null);

    const accept = async (event: { preventDefault(): void }) => {
        event.preventDefault();
        if (!name.trim() || !online || saving) return;
        setSaving(true);
        setFailure(null);
        try {
            await acceptInvite(userId, code, name);
            onDone('accepted');
        } catch (error: unknown) {
            setFailure(error instanceof InviteError ? error.code : 'unavailable');
            setSaving(false);
        }
    };

    if (area.state.status === 'loading') return <main className="coach-screen"><p role="status">Loading invite...</p></main>;

    const read: Read = area.state.status === 'ready' ? area.state.data : { problem: 'unavailable' };
    // "Unavailable" after Accept keeps the form, so the athlete can press Accept again.
    const refused = failure === 'unavailable' ? null : failure;
    if (read.problem !== null || refused !== null) {
        const problem = read.problem ?? refused!;
        return (
            <main className="coach-screen">
                <p role="alert">{COACH_INVITE_MESSAGES[problem]}</p>
                <div className="coach-actions">
                    {problem === 'unavailable' && <button type="button" className="coach-button primary" onClick={area.retry}>Retry</button>}
                    <button type="button" className="coach-button" onClick={() => onDone('declined')}>Continue</button>
                </div>
            </main>
        );
    }

    return (
        <main className="coach-screen coach-card">
            <h1>{read.invite.coachName} wants to coach you.</h1>
            <CoachConsentScope />
            <form onSubmit={event => void accept(event)}>
                <label className="coach-field">
                    The name your coach will see
                    <input type="text" value={name} maxLength={COACH_NAME_MAX_LENGTH} required onChange={event => setName(event.target.value)} />
                </label>
                {failure === 'unavailable' && <p className="coach-error" role="alert">{COACH_INVITE_MESSAGES.unavailable}</p>}
                {!online && <p role="status">You are offline. Accept when you are back online.</p>}
                <div className="coach-actions">
                    <button type="submit" className="coach-button primary" disabled={!online || saving || !name.trim()}>
                        {saving ? 'Accepting...' : 'Accept'}
                    </button>
                    <button type="button" className="coach-button" disabled={saving} onClick={() => onDone('declined')}>Decline</button>
                </div>
            </form>
        </main>
    );
}
