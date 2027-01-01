import { useCallback, useEffect } from 'react';
import { createCoachWriteContext } from '../../coaching/coachWrite';
import type { CoachChangeArea } from '../../coaching/models';
import { PERFORMANCE_TARGET_POLICIES } from '../../derived/assessments/performanceTargetPolicy';
import type { UserPreferences } from '../../engine/models';
import { preferencesService, type CoachPreferencesEdit } from '../../services/preferencesService';
import type { AthletePerformanceProfile } from '../../workouts/models';
import { applyEstimated1RmEdit } from '../preferences/estimated1RmEdit';
import type { AthleteSetupAreaProps } from './AthleteSetup';
import { requireCoachData, useCoachArea, useCoachSave } from './CoachArea';

/** The same list the athlete's own Preferences offers. */
export const ATHLETE_1RM_EXERCISE_IDS: readonly string[] =
    PERFORMANCE_TARGET_POLICIES.find(policy => policy.metricId === 'strength_1rm_kg')?.eligibleExerciseIds ?? [];

export const athleteStored1Rm = (preferences: UserPreferences, id: string): string =>
    String(preferences.performanceProfile?.strength?.estimated1RmKg?.[id] ?? preferences.performanceProfile?.estimated1RmKg?.[id] ?? '');

/** Only the changed lifts are applied, to the profile as stored at commit time. */
export function athleteMaxesEdit(changes: Readonly<Record<string, string>>, nowIso: string): CoachPreferencesEdit {
    const entries = Object.entries(changes);
    const typed = entries.filter(([, value]) => value.trim() !== '');
    const cleared = entries.filter(([, value]) => value.trim() === '').map(([id]) => id);
    return {
        ...(typed.length > 0 ? {
            performanceProfile: (current: AthletePerformanceProfile) =>
                typed.reduce((profile, [id, value]) => applyEstimated1RmEdit(profile, id, value, nowIso, 'coach'), current),
        } : {}),
        ...(cleared.length > 0 ? { clearedEstimated1RmIds: cleared } : {}),
    };
}

export function athleteWeightEdit(value: string, nowIso: string): CoachPreferencesEdit {
    return {
        performanceProfile: current => {
            const targetSources = Object.fromEntries(Object.entries(current.targetSources ?? {}).filter(([key]) => key !== 'weightKg'));
            const cleared = value.trim() === '';
            return {
                ...current,
                weightKg: cleared ? null : Number(value),
                weightMeasuredAt: cleared ? null : nowIso,
                targetSources: cleared ? targetSources : { ...targetSources, weightKg: 'coach' as const },
            };
        },
    };
}

/** One preferences-backed section: its own load, failure and save. */
export function useAthletePreferences({ athleteId, coachUid, onAccessError }: AthleteSetupAreaProps) {
    const load = useCallback(async () => requireCoachData(await preferencesService.getPreferencesState(athleteId)), [athleteId]);
    const area = useCoachArea(load, onAccessError);
    const save = useCoachSave(onAccessError);
    const { setData } = area;
    const { run } = save;
    const write = (changeArea: CoachChangeArea, summary: string, edit: CoachPreferencesEdit) => run(async () => {
        const context = createCoachWriteContext(coachUid, changeArea, summary);
        setData(await preferencesService.updateAsCoach(athleteId, edit, context));
    });
    return { area, save, write };
}

export function useAthleteDirty(name: string, dirty: boolean, onDirty: (area: string, dirty: boolean) => void) {
    useEffect(() => {
        onDirty(name, dirty);
        return () => onDirty(name, false);
    }, [name, dirty, onDirty]);
}
