import { useCallback, useEffect, useState } from 'react';
import { createCoachWriteContext } from '../../coaching/coachWrite';
import { coachingSettingsService, effectiveCoachingSettings, type CoachingSettingsInput } from '../../coaching/coachingSettingsService';
import { ALL_TRAINING_DAYS } from '../../coaching/models';
import type { ExternalWeekday } from '../../engine/models';
import { requireCoachData, useCoachArea, useCoachSave, type CoachAccessErrorHandler } from './CoachArea';
import { useCoachOnline } from './CoachOnline';
import { CoachSaveBar, CoachSection } from './CoachSection';

interface CoachScheduleSectionProps {
    userId: string;
    /** Set when a coach edits an athlete; absent for the athlete's own screen. */
    coachUid?: string;
    onAccessError?: CoachAccessErrorHandler;
    onDirty?: (area: string, dirty: boolean) => void;
}

const dayLabel = (day: ExternalWeekday): string => day[0].toUpperCase() + day.slice(1);
const sameSettings = (a: CoachingSettingsInput, b: CoachingSettingsInput): boolean =>
    a.autoShiftEnabled === b.autoShiftEnabled && a.trainingDays.join() === b.trainingDays.join();

function ScheduleForm({ stored, onSave, status, onDirty }: {
    stored: CoachingSettingsInput;
    onSave: (input: CoachingSettingsInput) => Promise<boolean>;
    status: { saving: boolean; saved: boolean; error: string | null };
    onDirty?: (area: string, dirty: boolean) => void;
}) {
    const [edit, setEdit] = useState<CoachingSettingsInput | null>(null);
    const online = useCoachOnline();
    const value = edit ?? stored;
    const dirty = edit !== null && !sameSettings(edit, stored);
    useEffect(() => {
        onDirty?.('schedule', dirty);
        return () => onDirty?.('schedule', false);
    }, [dirty, onDirty]);

    const toggleDay = (day: ExternalWeekday, checked: boolean) => setEdit({
        ...value,
        trainingDays: ALL_TRAINING_DAYS.filter(item => item === day ? checked : value.trainingDays.includes(item)),
    });

    const save = async (event: { preventDefault(): void }) => {
        event.preventDefault();
        if (!dirty || value.trainingDays.length === 0 || !online) return;
        if (await onSave(value)) setEdit(null);
    };

    return (
        <form onSubmit={event => void save(event)}>
            <label className="coach-check">
                <input type="checkbox" checked={value.autoShiftEnabled} onChange={event => setEdit({ ...value, autoShiftEnabled: event.target.checked })} />
                <span>Move missed sessions to later days automatically</span>
            </label>
            <fieldset>
                <legend>Training days</legend>
                <div className="coach-grid">
                    {ALL_TRAINING_DAYS.map(day => (
                        <label className="coach-check" key={day}>
                            <input type="checkbox" checked={value.trainingDays.includes(day)} onChange={event => toggleDay(day, event.target.checked)} />
                            <span>{dayLabel(day)}</span>
                        </label>
                    ))}
                </div>
            </fieldset>
            {value.trainingDays.length === 0 && <p className="coach-error" role="alert">Choose at least one training day.</p>}
            <CoachSaveBar label="Save schedule" disabled={!dirty || value.trainingDays.length === 0} online={online} status={status} />
        </form>
    );
}

/** Automatic shift and training days. A missing document means off, with every day allowed. */
export function CoachScheduleSection({ userId, coachUid, onAccessError, onDirty }: CoachScheduleSectionProps) {
    const load = useCallback(async (): Promise<CoachingSettingsInput> => {
        const state = await coachingSettingsService.getState(userId);
        if (state.status !== 'MISSING') requireCoachData(state);
        return effectiveCoachingSettings(state);
    }, [userId]);
    const area = useCoachArea(load, onAccessError);
    const save = useCoachSave(onAccessError);

    const write = (input: CoachingSettingsInput) => save.run(async () => {
        if (coachUid) {
            await coachingSettingsService.save(userId, input, createCoachWriteContext(coachUid, 'schedule', 'Updated automatic shift and training days'));
        } else {
            await coachingSettingsService.save(userId, input);
        }
        area.setData(input);
    });

    return (
        <CoachSection title="Automatic shift" area={area.state} onRetry={area.retry}>
            {stored => <ScheduleForm stored={stored} onSave={write} status={save} onDirty={onDirty} />}
        </CoachSection>
    );
}
