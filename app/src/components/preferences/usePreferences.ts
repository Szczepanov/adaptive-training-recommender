import { useState, useEffect, useCallback, useRef } from 'react';
import { isReadableProfile, preferencesService } from '../../services/preferencesService';
import { trainingIntentProfileService } from '../../services/trainingIntentProfileService';
import { DEFAULT_TRAINING_INTENT_PROFILE } from '../../engine/evergreenStrategy';
import type { UserPreferences, TrainingIntentProfile, TrainingPriority } from '../../engine/models';
import { getErrorMessage } from '../../utils/errors';
import { applyEstimated1RmEdit, isEstimated1RmInput, nextClearedIds } from './estimated1RmEdit';

export type TrainingIntentProfileDraft = Omit<TrainingIntentProfile, 'userId' | 'createdAt' | 'updatedAt'>;

export function defaultTrainingIntentProfile(): TrainingIntentProfileDraft {
  return {
    ...DEFAULT_TRAINING_INTENT_PROFILE,
    priorities: [...DEFAULT_TRAINING_INTENT_PROFILE.priorities],
    weeklyCommitment: { ...DEFAULT_TRAINING_INTENT_PROFILE.weeklyCommitment },
  };
}

export function usePreferences(userId: string) {
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [trainingIntentProfile, setTrainingIntentProfile] = useState<TrainingIntentProfileDraft>(defaultTrainingIntentProfile());
  const [isUnreadable, setIsUnreadable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasChanges, setHasChanges] = useState(false);
  // Explicit clears awaiting a save; a merge write cannot express them from the profile alone.
  const clearedEstimated1RmIds = useRef<ReadonlySet<string>>(new Set());
  const latestDraft = useRef({ preferences, trainingIntentProfile });
  useEffect(() => {
    latestDraft.current = { preferences, trainingIntentProfile };
  }, [preferences, trainingIntentProfile]);

  const loadPreferences = useCallback(async () => {
    try {
      setLoading(true);
      const [prefs, profileState] = await Promise.all([
        preferencesService.getPreferences(userId),
        trainingIntentProfileService.getProfileState(userId),
      ]);
      clearedEstimated1RmIds.current = new Set();
      setIsUnreadable(!!prefs && !isReadableProfile(prefs));

      if (!prefs) {
        // Initialize with defaults
        const defaults = await preferencesService.initializeDefaultPreferences(userId);
        setPreferences(defaults);
      } else {
        setPreferences(prefs);
      }
      if (profileState.status === 'AVAILABLE') {
        setTrainingIntentProfile({
          planningMode: profileState.data.planningMode,
          priorities: profileState.data.priorities,
          weeklyCommitment: profileState.data.weeklyCommitment,
          organizationPreference: profileState.data.organizationPreference,
          schemaVersion: profileState.data.schemaVersion,
          ...(profileState.data.capabilityMaintenance
            ? { capabilityMaintenance: profileState.data.capabilityMaintenance }
            : {}),
        });
      } else {
        setTrainingIntentProfile(defaultTrainingIntentProfile());
        if (profileState.status !== 'MISSING') setError('Training intent could not be loaded. Defaults are shown, but saving may fail until the service is available.');
      }
    } catch (err) {
      console.error('Error loading preferences:', err);
      setError('Failed to load preferences');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  const handleSave = async () => {
    if (!preferences) return;

    try {
      setSaving(true);
      setError(null);
      const savedClearedIds = [...clearedEstimated1RmIds.current];
      await Promise.all([
        preferencesService.upsertPreferences(userId, preferences, undefined, undefined, {
          clearedEstimated1RmIds: savedClearedIds,
        }),
        trainingIntentProfileService.upsert(userId, trainingIntentProfile),
      ]);
      clearedEstimated1RmIds.current = new Set(
        [...clearedEstimated1RmIds.current].filter(id => !savedClearedIds.includes(id)),
      );
      // An edit made while the write was in flight is not saved yet.
      const draft = latestDraft.current;
      if (draft.preferences === preferences && draft.trainingIntentProfile === trainingIntentProfile) {
        setHasChanges(false);
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err) || 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    loadPreferences();
    setHasChanges(false);
  };

  const updatePreference = useCallback(<K extends keyof UserPreferences>(
    key: K,
    value: UserPreferences[K]
  ) => {
    setPreferences(current => {
      if (!current) return current;
      setHasChanges(true);
      return { ...current, [key]: value };
    });
  }, []);

  const updateNestedPreference = useCallback(<K extends keyof UserPreferences['preferredUnits']>(
    key: K,
    value: UserPreferences['preferredUnits'][K]
  ) => {
    setPreferences(current => {
      if (!current) return current;
      setHasChanges(true);
      return {
        ...current,
        preferredUnits: {
          ...current.preferredUnits,
          [key]: value
        }
      };
    });
  }, []);

  const updatePerformanceProfile = useCallback((
    key: 'ftpWatts' | 'thresholdPaceSecPerKm' | 'lthrBpm' | 'cyclingLthr' | 'weightKg' | 'bodyFatPct',
    value: string
  ) => {
    setPreferences(current => {
      if (!current) return current;
      const profile = current.performanceProfile ?? {};
      const trimmedValue = value.trim();
      const numericValue = trimmedValue === '' ? null : Number(trimmedValue);
      if (numericValue !== null && !Number.isFinite(numericValue)) return current;

      const now = new Date().toISOString();
      const fieldMeasuredAt = numericValue === null ? null : now;
      const cycling = { ...profile.cycling };
      const running = { ...profile.running };
      const targetSources = { ...profile.targetSources };

      if (key === 'ftpWatts') {
        cycling.ftpWatts = numericValue;
        cycling.measuredAt = fieldMeasuredAt;
        if (numericValue === null) delete targetSources.ftpWatts;
        else targetSources.ftpWatts = 'manual';
      } else if (key === 'cyclingLthr') {
        cycling.lthrBpm = numericValue;
        cycling.measuredAt = fieldMeasuredAt;
        if (numericValue === null) delete targetSources.cyclingLthr;
        else targetSources.cyclingLthr = 'manual';
      } else if (key === 'thresholdPaceSecPerKm') {
        running.thresholdPaceSecPerKm = numericValue;
        running.measuredAt = fieldMeasuredAt;
        if (numericValue === null) delete targetSources.thresholdPaceSecPerKm;
        else targetSources.thresholdPaceSecPerKm = 'manual';
      } else if (key === 'lthrBpm') {
        running.lthrBpm = numericValue;
        running.measuredAt = fieldMeasuredAt;
        if (numericValue === null) delete targetSources.lthrBpm;
        else targetSources.lthrBpm = 'manual';
      } else if (key === 'weightKg') {
        if (numericValue === null) delete targetSources.weightKg;
        else targetSources.weightKg = 'manual';
      } else if (key === 'bodyFatPct') {
        if (numericValue === null) delete targetSources.bodyFatPct;
        else targetSources.bodyFatPct = 'manual';
      }

      setHasChanges(true);
      return {
        ...current,
        performanceProfile: {
          ...profile,
          // Legacy & top-level sync
          ftpWatts: key === 'ftpWatts' ? numericValue : profile.ftpWatts,
          thresholdPaceSecPerKm: key === 'thresholdPaceSecPerKm' ? numericValue : profile.thresholdPaceSecPerKm,
          lthrBpm: key === 'lthrBpm' ? numericValue : profile.lthrBpm,
          weightKg: key === 'weightKg' ? numericValue : profile.weightKg,
          bodyFatPct: key === 'bodyFatPct' ? numericValue : profile.bodyFatPct,
          weightMeasuredAt: key === 'weightKg' ? fieldMeasuredAt : profile.weightMeasuredAt,
          targetSources,
          cycling,
          running,
          measuredAt: now
        }
      };
    });
  }, []);

  const updateCapability = useCallback((key: 'powerMeter' | 'heartRateMonitor' | 'cadenceData', enabled: boolean) => {
    setPreferences(current => {
      if (!current) return current;
      const profile = current.performanceProfile ?? {};
      setHasChanges(true);
      return {
        ...current,
        performanceProfile: {
          ...profile,
          capabilities: {
            ...profile.capabilities,
            [key]: enabled
          }
        }
      };
    });
  }, []);

  const updateEstimated1Rm = useCallback((exerciseId: string, value: string) => {
    // Before preferences load there is nothing to edit, so no clear or unsaved change is recorded.
    if (!latestDraft.current.preferences || !isEstimated1RmInput(value)) return;

    clearedEstimated1RmIds.current = nextClearedIds(clearedEstimated1RmIds.current, exerciseId, value);
    const nowIso = new Date().toISOString();
    setPreferences(current => current && {
      ...current,
      performanceProfile: applyEstimated1RmEdit(current.performanceProfile, exerciseId, value, nowIso),
    });
    setHasChanges(true);
  }, []);

  const addPreferredModality = useCallback((modality: string) => {
    setPreferences(current => {
      if (!current || !modality.trim()) return current;
      const trimmed = modality.trim();
      const updatedPreferred = [...current.preferredModalities];
      if (!updatedPreferred.includes(trimmed)) {
        updatedPreferred.push(trimmed);
      }
      // Clean cross-list conflict automatically (Mutual Exclusion for preferences)
      const updatedAvoided = current.avoidedModalities.filter(m => m !== trimmed);

      setHasChanges(true);
      return {
        ...current,
        preferredModalities: updatedPreferred,
        avoidedModalities: updatedAvoided,
      };
    });
  }, []);

  const removePreferredModality = useCallback((modality: string) => {
    setPreferences(current => {
      if (!current) return current;
      const updated = current.preferredModalities.filter(m => m !== modality);
      setHasChanges(true);
      return { ...current, preferredModalities: updated };
    });
  }, []);

  const addAvoidedModality = useCallback((modality: string) => {
    setPreferences(current => {
      if (!current || !modality.trim()) return current;
      const trimmed = modality.trim();
      const updatedAvoided = [...current.avoidedModalities];
      if (!updatedAvoided.includes(trimmed)) {
        updatedAvoided.push(trimmed);
      }
      // Clean cross-list conflict automatically (Mutual Exclusion for preferences)
      const updatedPreferred = current.preferredModalities.filter(m => m !== trimmed);

      setHasChanges(true);
      return {
        ...current,
        preferredModalities: updatedPreferred,
        avoidedModalities: updatedAvoided,
      };
    });
  }, []);

  const removeAvoidedModality = useCallback((modality: string) => {
    setPreferences(current => {
      if (!current) return current;
      const updated = current.avoidedModalities.filter(m => m !== modality);
      setHasChanges(true);
      return { ...current, avoidedModalities: updated };
    });
  }, []);

  const updateTrainingIntentProfile = useCallback((update: Partial<TrainingIntentProfileDraft>) => {
    setTrainingIntentProfile(current => ({ ...current, ...update }));
    setHasChanges(true);
  }, []);

  const updateWeeklyCommitment = useCallback((key: keyof TrainingIntentProfileDraft['weeklyCommitment'], value: number) => {
    setTrainingIntentProfile(current => {
      setHasChanges(true);
      return {
        ...current,
        weeklyCommitment: { ...current.weeklyCommitment, [key]: value },
      };
    });
  }, []);

  const toggleTrainingPriority = useCallback((priority: TrainingPriority) => {
    setTrainingIntentProfile(current => {
      const priorities = current.priorities.includes(priority)
        ? current.priorities.filter(item => item !== priority)
        : [...current.priorities, priority];
      setHasChanges(true);
      return { ...current, priorities };
    });
  }, []);

  const moveTrainingPriority = useCallback((priority: TrainingPriority, direction: -1 | 1) => {
    setTrainingIntentProfile(current => {
      const index = current.priorities.indexOf(priority);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.priorities.length) return current;
      const priorities = [...current.priorities];
      [priorities[index], priorities[nextIndex]] = [priorities[nextIndex], priorities[index]];
      setHasChanges(true);
      return { ...current, priorities };
    });
  }, []);

  const addUnavailableModality = useCallback((modality: NonNullable<UserPreferences['unavailableModalities']>[number]) => {
    setPreferences(current => {
      if (!current || !modality) return current;
      const unavailableModalities = current.unavailableModalities ?? [];
      if (unavailableModalities.includes(modality)) return current;

      setHasChanges(true);
      return {
        ...current,
        unavailableModalities: [...unavailableModalities, modality],
        preferredModalities: current.preferredModalities.filter(item => item !== modality),
        avoidedModalities: current.avoidedModalities.filter(item => item !== modality),
      };
    });
  }, []);

  const removeUnavailableModality = useCallback((modality: NonNullable<UserPreferences['unavailableModalities']>[number]) => {
    setPreferences(current => {
      if (!current) return current;
      setHasChanges(true);
      return {
        ...current,
        unavailableModalities: (current.unavailableModalities ?? []).filter(item => item !== modality)
      };
    });
  }, []);

  return {
    preferences,
    isUnreadable,
    trainingIntentProfile,
    loading,
    saving,
    error,
    hasChanges,
    loadPreferences,
    handleSave,
    handleReset,
    updatePreference,
    updateNestedPreference,
    updatePerformanceProfile,
    updateCapability,
    updateEstimated1Rm,
    addPreferredModality,
    removePreferredModality,
    addAvoidedModality,
    removeAvoidedModality,
    updateTrainingIntentProfile,
    updateWeeklyCommitment,
    toggleTrainingPriority,
    moveTrainingPriority,
    addUnavailableModality,
    removeUnavailableModality
  };
}
