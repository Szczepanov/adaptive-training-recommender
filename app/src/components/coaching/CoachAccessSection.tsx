import { useCallback, useState } from 'react';
import { listActiveGrants, listRecentChanges, revokeGrant } from '../../coaching/grantService';
import type { CoachChangeArea, CoachGrant } from '../../coaching/models';
import { CoachAreaError, requireCoachData, useCoachArea, useCoachSave } from './CoachArea';
import { CoachConfirmDialog } from './CoachConfirmDialog';
import { CoachConsentScope } from './CoachConsentText';
import { formatCoachTimestamp } from './CoachDates';
import { useCoachOnline } from './CoachOnline';
import { CoachScheduleSection } from './CoachScheduleForm';
import { CoachSection } from './CoachSection';
import './Coaching.css';

const AREA_LABELS: Record<CoachChangeArea, string> = {
    goals: 'Goals', setup: 'Training setup', maxes: 'Maxes', plan: 'Plan', schedule: 'Schedule',
};

function Grants({ userId, onRemoved }: { userId: string; onRemoved: () => void }) {
    const load = useCallback(async () => {
        const state = await listActiveGrants(userId);
        const grants = requireCoachData(state, () => []);
        // A skipped, unreadable grant must never look like "no coach".
        if (grants.length === 0 && state.status === 'AVAILABLE' && state.issues?.length) {
            throw new CoachAreaError('Saved coach access could not be read.');
        }
        return grants;
    }, [userId]);
    const area = useCoachArea(load);
    const removal = useCoachSave();
    const online = useCoachOnline();
    const [confirming, setConfirming] = useState<CoachGrant | null>(null);

    const remove = () => {
        const grant = confirming;
        setConfirming(null);
        if (!grant) return;
        void removal.run(async () => {
            await revokeGrant(userId, grant.coachUid);
            area.retry();
            onRemoved();
        });
    };

    return (
        <>
            <CoachSection title="Who has access" area={area.state} onRetry={area.retry}>
                {grants => grants.length === 0 ? <p>You have no coach.</p> : (
                    <>
                        {grants.map(grant => (
                            <div key={grant.coachUid}>
                                <h3>{grant.coachName}</h3>
                                <button type="button" className="coach-button danger" aria-label={`Remove access for ${grant.coachName}`}
                                    disabled={!online || removal.saving} onClick={() => setConfirming(grant)}>
                                    Remove access
                                </button>
                            </div>
                        ))}
                        <CoachConsentScope />
                    </>
                )}
            </CoachSection>
            {removal.error && <p className="coach-error" role="alert">{removal.error}</p>}
            {confirming && (
                <CoachConfirmDialog
                    title="Remove access?" confirmLabel="Remove access"
                    message={`${confirming.coachName} will no longer see or change your data. They may keep what they have already seen or copied.`}
                    onConfirm={remove} onCancel={() => setConfirming(null)}
                />
            )}
        </>
    );
}

function Changes({ userId }: { userId: string }) {
    const load = useCallback(async () => {
        const state = await listRecentChanges(userId);
        const changes = requireCoachData(state, () => []);
        if (changes.length === 0 && state.status === 'AVAILABLE' && state.issues?.length) {
            throw new CoachAreaError('Saved changes could not be read.');
        }
        return changes;
    }, [userId]);
    const area = useCoachArea(load);
    // Compact when there is nothing to show: a loading or empty list takes no space.
    if (area.state.status === 'loading' || (area.state.status === 'ready' && area.state.data.length === 0)) return null;
    return (
        <CoachSection title="Recent changes by your coach" area={area.state} onRetry={area.retry}>
            {changes => (
                <ul className="coach-list">
                    {changes.map(change => (
                        <li key={change.id}>{change.summary} ({AREA_LABELS[change.area]}, {formatCoachTimestamp(change.createdAt)})</li>
                    ))}
                </ul>
            )}
        </CoachSection>
    );
}

/** The athlete's control over coach access. It also hosts the shift settings for athletes without a coach. */
export function CoachAccessSection({ userId }: { userId: string }) {
    const [removed, setRemoved] = useState(0);
    return (
        <div className="coach-access">
            <Grants userId={userId} onRemoved={() => setRemoved(current => current + 1)} />
            <Changes key={removed} userId={userId} />
            <CoachScheduleSection userId={userId} />
        </div>
    );
}
