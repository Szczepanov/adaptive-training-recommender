import { useState } from 'react';
import type { TrainingSettings } from '../../engine/models';
import { useAthleteDirty } from './AthletePreferenceData';
import type { AthleteSetupAreaProps } from './AthleteSetup';
import { useAthleteTrainingSettings } from './AthleteTrainingSettings';
import { useCoachOnline } from './CoachOnline';
import { CoachSaveBar, CoachSection } from './CoachSection';

type Equipment = TrainingSettings['equipment'];

const LABELS: Record<keyof Equipment, string> = {
    free_weights: 'Free weights',
    cable_machine: 'Cable machine',
    treadmill: 'Treadmill',
    indoor_bike: 'Stationary bike',
    pullup_bar: 'Pull-up bar',
    outdoor_bike: 'Bicycle (outdoor)',
    swim_access: 'Pool / swim access',
};

function EquipmentForm({ settings, section, onDirty }: {
    settings: TrainingSettings;
    section: ReturnType<typeof useAthleteTrainingSettings>;
    onDirty: AthleteSetupAreaProps['onDirty'];
}) {
    const [edits, setEdits] = useState<Partial<Equipment>>({});
    const online = useCoachOnline();
    const keys = Object.keys(LABELS) as Array<keyof Equipment>;
    const dirty = keys.some(key => edits[key] !== undefined && edits[key] !== settings.equipment[key]);
    useAthleteDirty('equipment', dirty, onDirty);

    const save = async (event: { preventDefault(): void }) => {
        event.preventDefault();
        if (!dirty || !online) return;
        if (await section.write('Updated equipment', { equipment: edits })) setEdits({});
    };

    return (
        <form onSubmit={event => void save(event)}>
            <div className="coach-grid">
                {keys.map(key => (
                    <label className="coach-check" key={key}>
                        <input type="checkbox" checked={edits[key] ?? settings.equipment[key]}
                            onChange={event => { const checked = event.target.checked; setEdits(current => ({ ...current, [key]: checked })); }} />
                        <span>{LABELS[key]}</span>
                    </label>
                ))}
            </div>
            <CoachSaveBar label="Save equipment" disabled={!dirty} online={online} status={section.save} />
        </form>
    );
}

export function AthleteEquipment(props: AthleteSetupAreaProps) {
    const section = useAthleteTrainingSettings(props);
    return (
        <CoachSection title="Equipment" area={section.area.state} onRetry={section.area.retry}>
            {settings => <EquipmentForm settings={settings} section={section} onDirty={props.onDirty} />}
        </CoachSection>
    );
}
