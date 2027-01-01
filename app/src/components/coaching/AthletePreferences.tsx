import { useState } from 'react';
import type { UserPreferences } from '../../engine/models';
import { EXERCISES_BY_ID } from '../../workouts/exercises';
import { isEstimated1RmInput } from '../preferences/estimated1RmEdit';
import {
    ATHLETE_1RM_EXERCISE_IDS, athleteMaxesEdit, athleteStored1Rm, athleteWeightEdit, useAthleteDirty, useAthletePreferences,
} from './AthletePreferenceData';
import type { AthleteSetupAreaProps } from './AthleteSetup';
import { useCoachOnline } from './CoachOnline';
import { CoachSaveBar, CoachSection } from './CoachSection';

type Preferences = ReturnType<typeof useAthletePreferences>;
type FormProps = { preferences: UserPreferences; section: Preferences; onDirty: AthleteSetupAreaProps['onDirty'] };

const submit = (action: () => void) => (event: { preventDefault(): void }) => {
    event.preventDefault();
    action();
};

function MaxesForm({ preferences, section, onDirty }: FormProps) {
    const [edits, setEdits] = useState<Record<string, string>>({});
    const online = useCoachOnline();
    const changes = Object.fromEntries(Object.entries(edits).filter(([id, value]) => value !== athleteStored1Rm(preferences, id)));
    const dirty = Object.keys(changes).length > 0;
    const valid = Object.values(changes).every(isEstimated1RmInput);
    useAthleteDirty('maxes', dirty, onDirty);

    const save = async () => {
        if (!dirty || !valid || !online) return;
        const edit = athleteMaxesEdit(changes, new Date().toISOString());
        if (await section.write('maxes', 'Updated strength maxes', edit)) setEdits({});
    };

    return (
        <form onSubmit={submit(() => void save())}>
            <p>Estimated 1RM in kg. Leave blank to use estimates from logged sets.</p>
            <div className="coach-grid">
                {ATHLETE_1RM_EXERCISE_IDS.map(id => (
                    <label className="coach-field" key={id}>
                        {EXERCISES_BY_ID.get(id)?.name ?? id}
                        <input type="number" min="1" step="any" value={edits[id] ?? athleteStored1Rm(preferences, id)}
                            onChange={event => { const value = event.target.value; setEdits(current => ({ ...current, [id]: value })); }} />
                    </label>
                ))}
            </div>
            <CoachSaveBar label="Save maxes" disabled={!dirty || !valid} online={online} status={section.save} />
        </form>
    );
}

function WeightForm({ preferences, section, onDirty }: FormProps) {
    const [edit, setEdit] = useState<string | null>(null);
    const online = useCoachOnline();
    const profile = preferences.performanceProfile;
    const stored = String(profile?.weightKg ?? '');
    const value = edit ?? stored;
    const dirty = value !== stored;
    const valid = value.trim() === '' || (Number(value) >= 20 && Number(value) <= 350);
    useAthleteDirty('weight', dirty, onDirty);

    const save = async () => {
        if (!dirty || !valid || !online) return;
        if (await section.write('setup', 'Updated body weight', athleteWeightEdit(value, new Date().toISOString()))) setEdit(null);
    };

    return (
        <form onSubmit={submit(() => void save())}>
            <label className="coach-field">
                Body weight (kg)
                <input type="number" min="20" max="350" step="0.1" value={value} onChange={event => setEdit(event.target.value)} />
            </label>
            {profile?.targetSources?.weightKg && <p>Source: {profile.targetSources.weightKg}</p>}
            <CoachSaveBar label="Save body weight" disabled={!dirty || !valid} online={online} status={section.save} />
        </form>
    );
}

const isMinutes = (value: string): boolean => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 1440;

function SessionLengthForm({ preferences, section, onDirty }: FormProps) {
    const [edits, setEdits] = useState<{ weekday?: string; weekend?: string }>({});
    const online = useCoachOnline();
    const weekday = edits.weekday ?? String(preferences.defaultWeekdayTimeMin);
    const weekend = edits.weekend ?? String(preferences.defaultWeekendTimeMin);
    const dirty = weekday !== String(preferences.defaultWeekdayTimeMin) || weekend !== String(preferences.defaultWeekendTimeMin);
    const valid = isMinutes(weekday) && isMinutes(weekend);
    useAthleteDirty('length', dirty, onDirty);

    const save = async () => {
        if (!dirty || !valid || !online) return;
        const edit = { defaultWeekdayTimeMin: Number(weekday), defaultWeekendTimeMin: Number(weekend) };
        if (await section.write('setup', 'Updated session length', edit)) setEdits({});
    };

    return (
        <form onSubmit={submit(() => void save())}>
            <div className="coach-grid">
                <label className="coach-field">
                    Weekday session (minutes)
                    <input type="number" min="1" max="1440" value={weekday} onChange={event => { const next = event.target.value; setEdits(current => ({ ...current, weekday: next })); }} />
                </label>
                <label className="coach-field">
                    Weekend session (minutes)
                    <input type="number" min="1" max="1440" value={weekend} onChange={event => { const next = event.target.value; setEdits(current => ({ ...current, weekend: next })); }} />
                </label>
            </div>
            <CoachSaveBar label="Save session length" disabled={!dirty || !valid} online={online} status={section.save} />
        </form>
    );
}

export function AthleteMaxes(props: AthleteSetupAreaProps) {
    const section = useAthletePreferences(props);
    return (
        <CoachSection title="Maxes" area={section.area.state} onRetry={section.area.retry}>
            {preferences => <MaxesForm preferences={preferences} section={section} onDirty={props.onDirty} />}
        </CoachSection>
    );
}

export function AthleteBodyWeight(props: AthleteSetupAreaProps) {
    const section = useAthletePreferences(props);
    return (
        <CoachSection title="Body weight" area={section.area.state} onRetry={section.area.retry}>
            {preferences => <WeightForm preferences={preferences} section={section} onDirty={props.onDirty} />}
        </CoachSection>
    );
}

export function AthleteSessionLength(props: AthleteSetupAreaProps) {
    const section = useAthletePreferences(props);
    return (
        <CoachSection title="Session length" area={section.area.state} onRetry={section.area.retry}>
            {preferences => <SessionLengthForm preferences={preferences} section={section} onDirty={props.onDirty} />}
        </CoachSection>
    );
}
