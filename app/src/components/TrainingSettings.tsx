import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { BodyRegion, GuardrailKey, InjuryConstraint, SessionTemplate, TrainingSettings as TrainingSettingsModel } from '../engine/models';
import { resolveInjuryRestrictions } from '../engine/injuryPolicy';
import { trainingSettingsService, buildRevertUpdate, UnreadableSettingsError, type TrainingSettingsUpdate } from '../services/trainingSettingsService';
import { getLocalDateString } from '../utils/localDate';
import { notifyFlagInputsChanged } from '../services/flagCaptureRuntime';
import { SCREEN_LABELS, type Screen } from '../types/navigation';
import { ProgressionBlockEditor } from './ProgressionBlockEditor';
import { ProgressionReviewPanel } from './ProgressionReviewPanel';
import { RecoveryAction } from './RecoveryAction';
import { SettingsDisclosure } from './SettingsDisclosure';
import './TrainingSettings.css';

interface TrainingSettingsProps {
  userId: string;
  onNavigate?: (screen: Screen) => void;
}

const equipmentLabels: Record<keyof TrainingSettingsModel['equipment'], string> = {
  free_weights: 'Free weights',
  cable_machine: 'Cable machine',
  treadmill: 'Treadmill',
  indoor_bike: 'Stationary bike',
  pullup_bar: 'Pull-up bar',
  outdoor_bike: 'Bicycle (outdoor)',
  swim_access: 'Pool / swim access',
};

const guardrailDetails: Record<GuardrailKey, { label: string; effect: string }> = {
  avoid_high_impact: { label: 'Block high-impact training', effect: 'Running, jumping, and field sessions will not be recommended.' },
  avoid_heavy_lower_body: { label: 'Block heavy lower-body work', effect: 'Heavy lower-body strength, running, and field sessions will not be recommended.' },
  avoid_overhead_pressing: { label: 'Block overhead pressing', effect: 'Templates containing overhead pressing will not be recommended.' },
  avoid_heavy_spinal_loading: { label: 'Block heavy spinal loading', effect: 'Templates containing heavy spinal loading will not be recommended.' },
};

const injuryRegions: Array<{ value: BodyRegion; label: string }> = [
  { value: 'knee', label: 'Knee' }, { value: 'achilles', label: 'Achilles' }, { value: 'ankle', label: 'Ankle' },
  { value: 'calf', label: 'Calf' }, { value: 'hamstring', label: 'Hamstring' }, { value: 'quadriceps', label: 'Quadriceps' },
  { value: 'adductor_groin', label: 'Adductor / groin' }, { value: 'hip', label: 'Hip' }, { value: 'lower_back', label: 'Lower back' },
  { value: 'shoulder', label: 'Shoulder' }, { value: 'elbow', label: 'Elbow' }, { value: 'wrist', label: 'Wrist' },
];
const injuryModalities: SessionTemplate['modality'][] = ['Running', 'Cycling', 'Swimming', 'Walking', 'Strength', 'Field', 'Mobility', 'Cross Training'];
const emptyInjuryDraft = { id: undefined as string | undefined, region: '', severity: 'limit' as InjuryConstraint['severity'], restrictedModalities: [] as SessionTemplate['modality'][], reviewBy: '', note: '' };

function CrossSurfaceNote({ onNavigate, children }: { onNavigate?: (screen: Screen) => void; children: ReactNode }) {
  return (
    <p className="section-intro">
      {children}{' '}
      {onNavigate && (
        <button type="button" onClick={() => onNavigate('preferences')}>
          Open {SCREEN_LABELS.preferences}
        </button>
      )}
    </p>
  );
}

export function TrainingSettings({ userId, onNavigate }: TrainingSettingsProps) {
  const [settings, setSettings] = useState<TrainingSettingsModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [injuryDraft, setInjuryDraft] = useState(emptyInjuryDraft);
  const [editingInjuryIndex, setEditingInjuryIndex] = useState<number | null>(null);
  const [undoState, setUndoState] = useState<{ message: string; revert: TrainingSettingsUpdate } | null>(null);
  const [undoInFlight, setUndoInFlight] = useState(false);
  // Forces ProgressionReviewPanel to re-mount and reload its due-block list after the
  // editor saves a new/revised block, rather than the two components sharing state.
  const [progressionRefreshKey, setProgressionRefreshKey] = useState(0);
  // A removal shifts row indices; while it saves, no other row may be opened for editing,
  // or the post-save index adjustment would retarget a newer editor at the wrong injury.
  const [injuryRemovalPending, setInjuryRemovalPending] = useState(false);
  const [isUnreadable, setIsUnreadable] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await trainingSettingsService.getTrainingSettings(userId));
      setError(null);
    } catch (cause) {
      console.error('Unable to load training settings', cause);
      setIsUnreadable(cause instanceof UnreadableSettingsError);
      setError('Unable to load training settings. Please try again.');
    }
  }, [userId]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const save = async (update: TrainingSettingsUpdate) => {
    try {
      const updated = await trainingSettingsService.updateTrainingSettings(userId, update.injuries !== undefined
        ? { ...update, injuryExpected: settings?.injuries ?? [], injuryHistoryExpected: settings?.injuryHistory ?? [] } : update);
      setSettings(updated);
      setError(null);
      notifyFlagInputsChanged(userId);
      return updated;
    } catch (cause) {
      console.error('Unable to save training settings', cause);
      setError('Unable to save that setting. Please try again.');
      return null;
    }
  };

  // Destructive autosaved changes (equipment, safety limits, injury constraints)
  // act as hard recommendation gates, so they persist instantly but offer a
  // one-shot Undo toast containing a field-scoped inverse patch. Non-destructive
  // edits (time/location, recovery preferences, migration review) keep plain
  // instant-save via `save` with no toast.
  const saveDestructive = async (update: TrainingSettingsUpdate, message: string) => {
    const revert = settings ? buildRevertUpdate(settings, update) : null;
    const updated = await save(update);
    if (updated) {
      setUndoState(revert ? { message, revert } : null);
    }
    return updated;
  };

  const undoLastChange = async () => {
    const current = undoState;
    if (!current || undoInFlight) return;

    setUndoInFlight(true);
    const restored = await save(current.revert);
    if (restored) {
      setUndoState(latest => latest === current ? null : latest);
      if (current.revert.injuries !== undefined) {
        setInjuryDraft(emptyInjuryDraft);
        setEditingInjuryIndex(null);
      }
    }
    setUndoInFlight(false);
  };

  const saveInjury = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settings) return;
    const existingId = editingInjuryIndex !== null ? (injuryDraft.id ?? settings.injuries?.[editingInjuryIndex]?.id) : undefined;
    const injury: InjuryConstraint = {
      ...(existingId ? { id: existingId } : {}),
      severity: injuryDraft.severity,
      ...(injuryDraft.region ? { region: injuryDraft.region as BodyRegion } : {}),
      ...(injuryDraft.restrictedModalities.length > 0 ? { restrictedModalities: injuryDraft.restrictedModalities } : {}),
      ...(injuryDraft.reviewBy ? { reviewBy: injuryDraft.reviewBy } : {}),
      ...(injuryDraft.note.trim() ? { note: injuryDraft.note.trim() } : {}),
    };
    const nextInjuries = [...(settings.injuries ?? [])];
    const isNewInjury = editingInjuryIndex === null;
    if (isNewInjury) nextInjuries.push(injury);
    else nextInjuries[editingInjuryIndex] = injury;
    if (await saveDestructive({ injuries: nextInjuries, ...(editingInjuryIndex !== null ? { injuryEditIndex: editingInjuryIndex } : {}) }, isNewInjury ? 'Injury constraint added.' : 'Injury constraint updated.')) {
      setInjuryDraft(emptyInjuryDraft);
      setEditingInjuryIndex(null);
    }
  };

  const editInjury = (injury: InjuryConstraint, index: number) => {
    if (injuryRemovalPending) return;
    setEditingInjuryIndex(index);
    setInjuryDraft({
      id: injury.id,
      region: injury.region ?? '',
      severity: injury.severity,
      restrictedModalities: injury.restrictedModalities ?? [],
      reviewBy: injury.reviewBy ?? '',
      note: injury.note ?? '',
    });
  };

  const removeInjury = async (index: number) => {
    if (!settings || injuryRemovalPending) return;
    const nextInjuries = (settings.injuries ?? []).filter((_, i) => i !== index);
    setInjuryRemovalPending(true);
    try {
      if (await saveDestructive({ injuries: nextInjuries }, 'Injury constraint removed.')) {
        if (editingInjuryIndex === index) {
          setInjuryDraft(emptyInjuryDraft);
          setEditingInjuryIndex(null);
        } else if (editingInjuryIndex !== null && index < editingInjuryIndex) {
          setEditingInjuryIndex(editingInjuryIndex - 1);
        }
      }
    } finally {
      setInjuryRemovalPending(false);
    }
  };

  const today = getLocalDateString();
  // ⚡ Bolt: Memoize derived injury restrictions to prevent recalculation on every draft keystroke
  const derivedRestrictions = useMemo(
    () => resolveInjuryRestrictions(settings?.injuries, today),
    [settings?.injuries, today],
  );
  const hasDerived = derivedRestrictions.restrictedModalities.length > 0
    || derivedRestrictions.impliedGuardrails.length > 0
    || derivedRestrictions.restrictedCategories.length > 0;

  if (!settings && isUnreadable) {
    return (
      <main className="training-settings">
        <p role="alert">Some of your training settings cannot be read, so nothing here can be changed.</p>
        <RecoveryAction label="Reset unreadable settings" confirmLabel="Reset"
          question="Only the parts that cannot be read return to their defaults. Check your equipment, limits and injuries afterwards."
          onConfirm={async () => { await trainingSettingsService.resetUnreadableSettings(userId); await load(); }} />
      </main>
    );
  }
  if (!settings) return <main className="training-settings"><p>{error ?? 'Loading training settings…'}</p></main>;

  return (
    <main className="training-settings">
      <header>
        <h1>{SCREEN_LABELS.constraints}</h1>
        <p>Equipment determines what can be prescribed. Safety limits are always enforced. Preferences only break ties between suitable options.</p>
        <p className="section-intro">Changes on this screen save automatically and act as hard gates: they remove sessions from every recommendation. Softer tie-breaks live in {SCREEN_LABELS.preferences} and only apply after an explicit save there.</p>
      </header>
      {error && <p className="settings-error" role="alert">{error}</p>}
      {undoState && (
        <div className="settings-undo-toast" role="status" aria-live="polite" aria-atomic="true">
          <span>{undoState.message}</span>
          <button type="button" disabled={undoInFlight} onClick={() => void undoLastChange()}>{undoInFlight ? 'Undoing…' : 'Undo'}</button>
          <button type="button" disabled={undoInFlight} onClick={() => setUndoState(null)} aria-label="Dismiss undo">Dismiss</button>
        </div>
      )}
      {!settings.migration.legacyReviewed && (
        <section className="settings-review" aria-labelledby="legacy-review-title">
          <h2 id="legacy-review-title">Review migrated settings</h2>
          <p>We could not safely infer your previous equipment and injury toggles. Confirm the settings below before relying on them.</p>
          <button type="button" onClick={() => void save({ migration: { legacyReviewed: true } })}>I have reviewed these settings</button>
        </section>
      )}

      <SettingsDisclosure title="Available equipment & sport access" titleId="equipment-title">
        <p className="section-intro">Turn on only equipment and venues you can reliably use for a typical session. Pool access may be indoor or outdoor.</p>
        <CrossSurfaceNote onNavigate={onNavigate}>Related: {SCREEN_LABELS.preferences} → “Unavailable Training Types” excludes modalities by name, even when the equipment here would allow them.</CrossSurfaceNote>
        <div className="settings-list">
          {Object.entries(equipmentLabels).map(([key, label]) => (
            <label className="setting-row" key={key}>
              <input type="checkbox" checked={settings.equipment[key as keyof TrainingSettingsModel['equipment']]} onChange={(event) => void saveDestructive({ equipment: { [key]: event.target.checked } }, `${label} ${event.target.checked ? 'enabled' : 'disabled'}.`)} />
              <span><strong>{label}</strong><small>{settings.equipment[key as keyof TrainingSettingsModel['equipment']] ? 'Available for recommendations' : 'Not used in recommendations'}</small></span>
            </label>
          ))}
        </div>
      </SettingsDisclosure>

      <SettingsDisclosure title="Safety limits" titleId="guardrails-title" defaultOpen>
        <p className="section-intro">These limits remove matching sessions from every recommendation, including “Harder”. This is not medical advice.</p>
        <CrossSurfaceNote onNavigate={onNavigate}>Related: mere dislikes (no safety impact) belong in {SCREEN_LABELS.preferences} → “Training I’d Rather Avoid”, which only penalizes rather than blocks.</CrossSurfaceNote>
        <div className="settings-list">
          {Object.entries(guardrailDetails).map(([key, detail]) => (
            <label className="setting-row" key={key}>
              <input type="checkbox" checked={settings.guardrails[key as GuardrailKey]} onChange={(event) => void saveDestructive({ guardrails: { [key]: event.target.checked } }, `${detail.label} ${event.target.checked ? 'enabled' : 'disabled'}.`)} />
              <span><strong>{detail.label}</strong><small>{detail.effect}</small></span>
            </label>
          ))}
        </div>
      </SettingsDisclosure>

      <SettingsDisclosure title="Time and location" titleId="availability-title">
        <p className="section-intro">These limits are hard caps: longer sessions are never recommended.</p>
        <CrossSurfaceNote onNavigate={onNavigate}>Related: {SCREEN_LABELS.preferences} → “Default Available Duration” holds soft time budgets that shape durations without gating.</CrossSurfaceNote>
        <div className="time-inputs">
          <label>Weekday session limit (minutes)<input type="number" min="0" max="1440" value={settings.defaults.weekdayMaxMinutes ?? ''} onChange={(event) => void save({ defaults: { weekdayMaxMinutes: event.target.value === '' ? null : Number(event.target.value) } })} /></label>
          <label>Weekend session limit (minutes)<input type="number" min="0" max="1440" value={settings.defaults.weekendMaxMinutes ?? ''} onChange={(event) => void save({ defaults: { weekendMaxMinutes: event.target.value === '' ? null : Number(event.target.value) } })} /></label>
        </div>
        <fieldset>
          <legend>Training location requirement</legend>
          <p className="section-intro">This is the persistent requirement. A one-day indoor-only override lives in today’s check-in availability.</p>
          {(['either', 'indoor', 'outdoor'] as const).map((environment) => <label key={environment}><input type="radio" name="environment" checked={settings.defaults.environment === environment} onChange={() => void save({ defaults: { environment } })} /> {environment === 'either' ? 'Any location' : `${environment[0].toUpperCase()}${environment.slice(1)} only`}</label>)}
        </fieldset>
      </SettingsDisclosure>

      <SettingsDisclosure title="Recovery preferences" titleId="preferences-title">
        <label className="setting-row"><input type="checkbox" checked={settings.preferences.preferActiveRecovery} onChange={(event) => void save({ preferences: { preferActiveRecovery: event.target.checked } })} /><span><strong>Prefer active recovery</strong><small>When recovery is needed, mobility is ranked ahead of total rest when both are suitable.</small></span></label>
      </SettingsDisclosure>

      <SettingsDisclosure title="Active Injury Constraints" titleId="injuries-title">
        <p className="section-intro">Structured injuries dynamically derive guardrails, restricted modalities, and restricted categories. Expired review dates are automatically ignored.</p>

        <form onSubmit={saveInjury} className="injury-form">
          <h3 className="injury-form-title">{editingInjuryIndex === null ? 'Add injury constraint' : 'Edit injury constraint'}</h3>
          <div className="injury-fields-grid">
            <label className="injury-form-label">
              <span>Body region</span>
              <select value={injuryDraft.region} onChange={(event) => setInjuryDraft(current => ({ ...current, region: event.target.value }))}>
                <option value="">No specific region</option>
                {injuryRegions.map(region => <option key={region.value} value={region.value}>{region.label}</option>)}
              </select>
            </label>
            <label className="injury-form-label">
              <span>Severity</span>
              <select value={injuryDraft.severity} onChange={(event) => setInjuryDraft(current => ({ ...current, severity: event.target.value as InjuryConstraint['severity'] }))}>
                <option value="monitor">Monitor</option>
                <option value="limit">Limit</option>
                <option value="exclude">Exclude</option>
              </select>
            </label>
            <label className="injury-form-label">
              <span>Review by (optional)</span>
              <input type="date" value={injuryDraft.reviewBy} onChange={(event) => setInjuryDraft(current => ({ ...current, reviewBy: event.target.value }))} />
            </label>
          </div>
          <fieldset className="injury-modalities-fieldset">
            <legend>Explicitly restricted modalities (optional)</legend>
            <div className="injury-modalities-checkboxes">
              {injuryModalities.map(modality => (
                <label key={modality} className="injury-modality-item">
                  <input
                    type="checkbox"
                    checked={injuryDraft.restrictedModalities.includes(modality)}
                    onChange={(event) => setInjuryDraft(current => ({
                      ...current,
                      restrictedModalities: event.target.checked
                        ? [...current.restrictedModalities, modality]
                        : current.restrictedModalities.filter(item => item !== modality),
                    }))}
                  />
                  <span>{modality}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="injury-form-label">
            <span>Note (optional)</span>
            <textarea
              rows={2}
              value={injuryDraft.note}
              onChange={(event) => setInjuryDraft(current => ({ ...current, note: event.target.value }))}
              placeholder="e.g. Flare-up during heavy loading, avoid impact"
            />
          </label>
          <div className="injury-form-actions">
            <button type="submit" className="btn-injury-submit">
              {editingInjuryIndex === null ? '+ Add injury constraint' : 'Save injury constraint'}
            </button>
            {editingInjuryIndex !== null && (
              <button
                type="button"
                className="btn-injury-cancel"
                onClick={() => { setInjuryDraft(emptyInjuryDraft); setEditingInjuryIndex(null); }}
              >
                Cancel editing
              </button>
            )}
          </div>
        </form>

        {settings.injuries && settings.injuries.length > 0 ? (
          <div className="injuries-list">
            {settings.injuries.map((inj, index) => (
              <div key={inj.id ?? index} className="injury-card-item">
                <div className="injury-card-details">
                  <div className="injury-card-header">
                    <strong className="injury-card-region">{inj.region ? inj.region.toUpperCase().replace('_', ' ') : 'General Activity'}</strong>
                    <span className={`injury-severity-pill severity-${inj.severity}`}>{inj.severity}</span>
                  </div>
                  {inj.reviewBy && <span className="injury-card-review">Review by: {inj.reviewBy}</span>}
                  {inj.note && <span className="injury-card-note">Note: {inj.note}</span>}
                </div>
                <div className="injury-card-actions">
                  <button type="button" className="btn-injury-action edit" disabled={injuryRemovalPending} onClick={() => editInjury(inj, index)}>Edit</button>
                  <button type="button" className="btn-injury-action remove" disabled={injuryRemovalPending} onClick={() => void removeInjury(index)}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="no-injuries-text"><small>No active injuries recorded.</small></p>
        )}

        {hasDerived && (
          <div className="derived-restrictions" style={{ marginTop: '12px', padding: '8px 12px', background: '#f5f5f5', borderRadius: '4px' }}>
            <h4>Derived Restrictions (Read-only)</h4>
            {derivedRestrictions.restrictedModalities.length > 0 && <p><small><strong>Restricted Modalities:</strong> {derivedRestrictions.restrictedModalities.join(', ')}</small></p>}
            {derivedRestrictions.impliedGuardrails.length > 0 && <p><small><strong>Implied Guardrails:</strong> {derivedRestrictions.impliedGuardrails.join(', ')}</small></p>}
            {derivedRestrictions.restrictedCategories.length > 0 && <p><small><strong>Restricted Categories:</strong> {derivedRestrictions.restrictedCategories.join(', ')}</small></p>}
          </div>
        )}
      </SettingsDisclosure>

      {/* ADR-0037 H5c: report-only review (H5b) becomes a real, confirmable feature here.
          Neither section feeds any live recommendation yet -- see the H5c design doc's
          'no recommendation-time query' invariant -- so they are intentionally last,
          after every hard-gating setting above. */}
      <SettingsDisclosure title="Progression Review" titleId="progression-review-title">
        <ProgressionReviewPanel key={progressionRefreshKey} userId={userId} />
      </SettingsDisclosure>
      <SettingsDisclosure title="Progression Blocks" titleId="progression-blocks-title">
        <ProgressionBlockEditor userId={userId} onBlockSaved={() => setProgressionRefreshKey(current => current + 1)} />
      </SettingsDisclosure>
    </main>
  );
}
