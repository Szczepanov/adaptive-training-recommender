import { useCallback } from 'react';
import { createCoachWriteContext } from '../../coaching/coachWrite';
import { trainingSettingsService, type TrainingSettingsUpdate } from '../../services/trainingSettingsService';
import type { AthleteSetupAreaProps } from './AthleteSetup';
import { requireCoachData, useCoachArea, useCoachSave } from './CoachArea';

/** Peeks only: the athlete's app owns creation and migration of this document. */
export function useAthleteTrainingSettings({ athleteId, coachUid, onAccessError }: AthleteSetupAreaProps) {
    const load = useCallback(async () => requireCoachData(await trainingSettingsService.peekTrainingSettingsState(athleteId)), [athleteId]);
    const area = useCoachArea(load, onAccessError);
    const save = useCoachSave(onAccessError);
    const { setData } = area;
    const { run } = save;
    const write = (summary: string, update: TrainingSettingsUpdate) => run(async () => {
        const context = createCoachWriteContext(coachUid, 'setup', summary);
        setData(await trainingSettingsService.updateTrainingSettings(athleteId, update, context));
    });
    return { area, save, write };
}
