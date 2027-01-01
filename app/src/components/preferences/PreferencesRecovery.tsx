import { Component, type ReactNode } from 'react';
import { preferencesService } from '../../services/preferencesService';
import { RecoveryAction } from '../RecoveryAction';

export function UnreadablePreferences({ userId, onReset }: { userId: string; onReset: () => void }) {
  return (
    <div className="preferences-container">
      <div className="error-state">
        <p role="alert">Some of your performance values cannot be read, so your preferences cannot be shown or saved.</p>
        <RecoveryAction label="Reset unreadable values" confirmLabel="Reset"
          question="Only the values that cannot be read are removed. Check your weight, maxes and thresholds afterwards."
          onConfirm={async () => { await preferencesService.resetUnreadableProfile(userId); onReset(); }} />
      </div>
    </div>
  );
}

interface PreferencesBoundaryProps { fallback: ReactNode; children: ReactNode }

/** Keeps a value that breaks the form from taking the rest of the screen with it. */
export class PreferencesBoundary extends Component<PreferencesBoundaryProps, { hasFailed: boolean }> {
  state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  render() {
    return this.state.hasFailed ? this.props.fallback : this.props.children;
  }
}
