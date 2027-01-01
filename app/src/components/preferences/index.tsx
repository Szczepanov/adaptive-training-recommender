import { useState } from 'react';
import { usePreferences } from './usePreferences';
import { PreferencesBoundary, UnreadablePreferences } from './PreferencesRecovery';
import { PreferencesHeader } from './PreferencesHeader';
import { PreferencesFooter } from './PreferencesFooter';
import { TrainingPlanSection } from './TrainingPlanSection';
import { ModalitySections } from './ModalitySections';
import { StyleSections } from './StyleSections';
import { PerformanceSections } from './PerformanceSections';
import { GarminConnectionSection } from './GarminConnectionSection';
import { GoogleHealthConnectionSection } from './GoogleHealthConnectionSection';
import { HealthRunYogaPresetSection } from './HealthRunYogaPresetSection';
import { OnboardingRelaunchSection } from './OnboardingRelaunchSection';
import { SettingsDisclosure } from '../SettingsDisclosure';
import { CoachAccessSection } from '../coaching/CoachAccessSection';
import type { Screen } from '../../types/navigation';
import '../Preferences.css';
import './CoachPreferencesDisclosure.css';

interface PreferencesProps {
  userId: string;
  onNavigate?: (screen: Screen) => void;
}

export function Preferences({ userId, onNavigate }: PreferencesProps) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(current => current + 1);
  return (
    <>
      <PreferencesBoundary key={attempt} fallback={<UnreadablePreferences userId={userId} onReset={retry} />}>
        <PreferencesForm userId={userId} onNavigate={onNavigate} onReset={retry} />
      </PreferencesBoundary>
      {/* Outside the form: a coach can edit values the form shows, and must never be able to hide "Remove access". */}
      <div className="preferences-container">
        <div className="preferences-content">
          <SettingsDisclosure title="Coach" titleId="preferences-coach-title">
            <CoachAccessSection userId={userId} />
          </SettingsDisclosure>
        </div>
      </div>
    </>
  );
}

function PreferencesForm({ userId, onNavigate, onReset }: PreferencesProps & { onReset: () => void }) {
  const {
    preferences,
    trainingIntentProfile,
    isUnreadable,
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
  } = usePreferences(userId);

  if (loading) {
    return (
      <div className="preferences-container">
        <div className="loading-state">
          <p>Loading preferences...</p>
        </div>
      </div>
    );
  }

  if (isUnreadable) return <UnreadablePreferences userId={userId} onReset={onReset} />;

  if (!preferences) {
    return (
      <div className="preferences-container">
        <div className="error-state">
          <p>Failed to load preferences</p>
          <button onClick={loadPreferences}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="preferences-container">
      <PreferencesHeader hasChanges={hasChanges} />

      {error && (
        <div className="error-message">
          {error}
        </div>
      )}

      <div className="preferences-content">
        <GarminConnectionSection userId={userId} />

        <GoogleHealthConnectionSection userId={userId} />

        <HealthRunYogaPresetSection
          userId={userId}
          onApplied={loadPreferences}
        />

        <OnboardingRelaunchSection userId={userId} disabled={hasChanges} />

        <TrainingPlanSection
          trainingIntentProfile={trainingIntentProfile}
          updateTrainingIntentProfile={updateTrainingIntentProfile}
          toggleTrainingPriority={toggleTrainingPriority}
          moveTrainingPriority={moveTrainingPriority}
          updateWeeklyCommitment={updateWeeklyCommitment}
        />

        <ModalitySections
          preferences={preferences}
          onNavigate={onNavigate}
          addPreferredModality={addPreferredModality}
          removePreferredModality={removePreferredModality}
          addAvoidedModality={addAvoidedModality}
          removeAvoidedModality={removeAvoidedModality}
          addUnavailableModality={addUnavailableModality}
          removeUnavailableModality={removeUnavailableModality}
        />

        <StyleSections
          preferences={preferences}
          onNavigate={onNavigate}
          updatePreference={updatePreference}
          updateNestedPreference={updateNestedPreference}
        />

        <PerformanceSections
          preferences={preferences}
          updateCapability={updateCapability}
          updatePerformanceProfile={updatePerformanceProfile}
          updateEstimated1Rm={updateEstimated1Rm}
        />
      </div>

      <PreferencesFooter
        hasChanges={hasChanges}
        saving={saving}
        handleSave={handleSave}
        handleReset={handleReset}
      />
    </div>
  );
}
