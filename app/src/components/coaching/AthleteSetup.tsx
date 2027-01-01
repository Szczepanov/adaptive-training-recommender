import { useCallback, useEffect, useMemo, useState } from 'react';
import { Goals } from '../Goals';
import { AthleteBodyWeight, AthleteMaxes, AthleteSessionLength } from './AthletePreferences';
import { AthleteEquipment } from './AthleteEquipment';
import { AthleteInjuries } from './AthleteInjuries';
import type { CoachAccessErrorHandler } from './CoachArea';
import { CoachScheduleSection } from './CoachScheduleForm';

interface AthleteSetupProps {
    athleteId: string;
    coachUid: string;
    onAccessError: CoachAccessErrorHandler;
    onDirtyChange?: (dirty: boolean) => void;
}

export type AthleteSetupAreaProps = AthleteSetupProps & { onDirty: (area: string, dirty: boolean) => void };

/** Independent sections: each loads, fails and saves alone. */
export function AthleteSetup(props: AthleteSetupProps) {
    const { athleteId, coachUid, onAccessError, onDirtyChange } = props;
    const [dirtyAreas, setDirtyAreas] = useState<readonly string[]>([]);
    const onDirty = useCallback((area: string, dirty: boolean) => setDirtyAreas(current => {
        if (current.includes(area) === dirty) return current;
        return dirty ? [...current, area] : current.filter(item => item !== area);
    }), []);
    const dirty = dirtyAreas.length > 0;
    useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
    const coach = useMemo(() => ({ coachUid, onAccessError }), [coachUid, onAccessError]);
    const area = { ...props, onDirty };

    return (
        <>
            <Goals userId={athleteId} coach={coach} />
            <AthleteMaxes {...area} />
            <AthleteBodyWeight {...area} />
            <AthleteSessionLength {...area} />
            <CoachScheduleSection userId={athleteId} coachUid={coachUid} onAccessError={onAccessError} onDirty={onDirty} />
            <AthleteEquipment {...area} />
            <AthleteInjuries {...area} />
        </>
    );
}
