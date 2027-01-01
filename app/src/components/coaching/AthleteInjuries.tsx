import { useState } from 'react';
import type { BodyRegion, InjuryConstraint, SessionTemplate, TrainingSettings } from '../../engine/models';
import { useAthleteDirty } from './AthletePreferenceData';
import type { AthleteSetupAreaProps } from './AthleteSetup';
import { useAthleteTrainingSettings } from './AthleteTrainingSettings';
import { CoachConfirmDialog } from './CoachConfirmDialog';
import { useCoachOnline } from './CoachOnline';
import { CoachSaveBar, CoachSection } from './CoachSection';

const REGIONS: ReadonlyArray<[BodyRegion, string]> = [
    ['knee', 'Knee'], ['achilles', 'Achilles'], ['ankle', 'Ankle'], ['calf', 'Calf'], ['hamstring', 'Hamstring'],
    ['quadriceps', 'Quadriceps'], ['adductor_groin', 'Adductor / groin'], ['hip', 'Hip'], ['lower_back', 'Lower back'],
    ['shoulder', 'Shoulder'], ['elbow', 'Elbow'], ['wrist', 'Wrist'],
];
const MODALITIES: SessionTemplate['modality'][] = ['Running', 'Cycling', 'Swimming', 'Walking', 'Strength', 'Field', 'Mobility', 'Cross Training'];

interface Draft {
    index: number | null;
    region: BodyRegion | '';
    severity: InjuryConstraint['severity'];
    restrictedModalities: SessionTemplate['modality'][];
    reviewBy: string;
    note: string;
}

const EMPTY: Draft = { index: null, region: '', severity: 'limit', restrictedModalities: [], reviewBy: '', note: '' };

const regionLabel = (injury: InjuryConstraint): string => REGIONS.find(([id]) => id === injury.region)?.[1] ?? 'General';

function injuryFromDraft(draft: Draft, id: string | undefined): InjuryConstraint {
    return {
        ...(id ? { id } : {}),
        severity: draft.severity,
        ...(draft.region ? { region: draft.region } : {}),
        ...(draft.restrictedModalities.length > 0 ? { restrictedModalities: draft.restrictedModalities } : {}),
        ...(draft.reviewBy ? { reviewBy: draft.reviewBy } : {}),
        ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
    };
}

function InjuryForm({ settings, section, onDirty }: {
    settings: TrainingSettings;
    section: ReturnType<typeof useAthleteTrainingSettings>;
    onDirty: AthleteSetupAreaProps['onDirty'];
}) {
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [removing, setRemoving] = useState<number | null>(null);
    const online = useCoachOnline();
    const injuries = settings.injuries ?? [];
    const dirty = JSON.stringify(draft) !== JSON.stringify(draft.index === null ? EMPTY : draftOf(injuries[draft.index], draft.index));
    useAthleteDirty('injuries', dirty, onDirty);

    // The service refuses the write when the list changed since it was loaded.
    const write = (summary: string, next: InjuryConstraint[], editIndex?: number) => section.write(summary, {
        injuries: next,
        injuryExpected: injuries,
        injuryHistoryExpected: settings.injuryHistory ?? [],
        ...(editIndex !== undefined ? { injuryEditIndex: editIndex } : {}),
    });

    const save = async (event: { preventDefault(): void }) => {
        event.preventDefault();
        if (!online) return;
        const { index } = draft;
        const injury = injuryFromDraft(draft, index === null ? undefined : injuries[index]?.id);
        const next = index === null ? [...injuries, injury] : injuries.map((item, i) => i === index ? injury : item);
        if (await write(index === null ? 'Added an injury' : 'Updated an injury', next, index ?? undefined)) setDraft(EMPTY);
    };

    const remove = async () => {
        const index = removing;
        setRemoving(null);
        if (index === null || !online) return;
        if (await write('Removed an injury', injuries.filter((_, i) => i !== index))) setDraft(EMPTY);
    };

    const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));

    return (
        <>
            {injuries.length === 0 && <p>No injuries recorded.</p>}
            <ul className="coach-list">
                {injuries.map((injury, index) => (
                    <li key={injury.id ?? index}>
                        <span>{regionLabel(injury)}, {injury.severity}{injury.note ? `: ${injury.note}` : ''}</span>
                        <span className="coach-actions">
                            <button type="button" className="coach-button" aria-label={`Edit ${regionLabel(injury)} injury`} onClick={() => setDraft(draftOf(injury, index))}>Edit</button>
                            <button type="button" className="coach-button" aria-label={`Remove ${regionLabel(injury)} injury`} disabled={!online || section.save.saving} onClick={() => setRemoving(index)}>Remove</button>
                        </span>
                    </li>
                ))}
            </ul>
            <form onSubmit={event => void save(event)}>
                <h3>{draft.index === null ? 'Add injury' : 'Edit injury'}</h3>
                <div className="coach-grid">
                    <label className="coach-field">
                        Body region
                        <select value={draft.region} onChange={event => set({ region: event.target.value as Draft['region'] })}>
                            <option value="">No specific region</option>
                            {REGIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        </select>
                    </label>
                    <label className="coach-field">
                        Severity
                        <select value={draft.severity} onChange={event => set({ severity: event.target.value as Draft['severity'] })}>
                            <option value="monitor">Monitor</option>
                            <option value="limit">Limit</option>
                            <option value="exclude">Exclude</option>
                        </select>
                    </label>
                    <label className="coach-field">
                        Review by (optional)
                        <input type="date" value={draft.reviewBy} onChange={event => set({ reviewBy: event.target.value })} />
                    </label>
                </div>
                <fieldset>
                    <legend>Restricted training types (optional)</legend>
                    <div className="coach-grid">
                        {MODALITIES.map(modality => (
                            <label className="coach-check" key={modality}>
                                <input type="checkbox" checked={draft.restrictedModalities.includes(modality)}
                                    onChange={event => set({ restrictedModalities: event.target.checked ? [...draft.restrictedModalities, modality] : draft.restrictedModalities.filter(item => item !== modality) })} />
                                <span>{modality}</span>
                            </label>
                        ))}
                    </div>
                </fieldset>
                <label className="coach-field">
                    Note (optional)
                    <textarea rows={2} value={draft.note} onChange={event => set({ note: event.target.value })} />
                </label>
                <CoachSaveBar label={draft.index === null ? 'Add injury' : 'Save injury'} disabled={!dirty} online={online} status={section.save} />
                {draft.index !== null && <button type="button" className="coach-button" onClick={() => setDraft(EMPTY)}>Cancel editing</button>}
            </form>
            {removing !== null && (
                <CoachConfirmDialog title="Remove injury?" message="Sessions it restricts will be allowed again." confirmLabel="Remove injury"
                    onConfirm={() => void remove()} onCancel={() => setRemoving(null)} />
            )}
        </>
    );
}

function draftOf(injury: InjuryConstraint | undefined, index: number): Draft {
    if (!injury) return EMPTY;
    return {
        index,
        region: injury.region ?? '',
        severity: injury.severity,
        restrictedModalities: injury.restrictedModalities ?? [],
        reviewBy: injury.reviewBy ?? '',
        note: injury.note ?? '',
    };
}

export function AthleteInjuries(props: AthleteSetupAreaProps) {
    const section = useAthleteTrainingSettings(props);
    return (
        <CoachSection title="Injuries" area={section.area.state} onRetry={section.area.retry}>
            {settings => <InjuryForm settings={settings} section={section} onDirty={props.onDirty} />}
        </CoachSection>
    );
}
