import { decisionComposer } from '../engine/composer';
import { checkinService } from '../services/checkinService';
import { activityService } from '../services/activityService';
import { goalService } from '../services/goalService';
import { preferencesService } from '../services/preferencesService';
import { planBlockService } from '../services/planBlockService';
import { recommendationService } from '../services/recommendationService';
import { recoverySnapshotService } from '../services/recoverySnapshotService';
import { activityOverrideService } from '../services/activityOverrideService';
import { activityAnnotationService, type ActivityAnnotation, type LapAnnotation } from '../services/activityAnnotationService';
import { trainingSettingsService } from '../services/trainingSettingsService';
import { buildFlagEvaluationRevision, flagEvaluationRepository } from '../services/flagEvaluationPersistence';
import { trainingIntentProfileService } from '../services/trainingIntentProfileService';
import { scheduleOverlayService } from '../services/scheduleOverlayService';
import { strengthSessionService } from '../services/strengthSessionService';
import { strengthHistoryReadService } from '../services/strengthHistoryReadService';
import { sessionExecutionService } from '../services/sessionExecutionService';
import { sessionDefinitionService } from '../services/sessionDefinitionService';
import { executionPrescriptionService } from '../services/executionPrescriptionService';
import { externalPlanService } from '../services/externalPlanService';
import { fixedActivityService } from '../services/fixedActivityService';
import { sessionOccurrenceService } from '../services/sessionOccurrenceService';
import { scheduleWindowService } from '../services/scheduleWindowService';
import { intentBlockService } from '../services/intentBlockService';
import { performedTrainingOccurrenceRepository } from '../training-occurrence/repository';
import { garminConnectionService } from '../services/garminConnectionService';
import { garminSyncRequestService } from '../services/garminSyncRequestService';
import { nutritionService } from '../nutrition/nutritionService';
import type { SessionOccurrence, ExternalPlanSessionOccurrence } from '../sessions/models';
import { decisionJournalService } from '../services/decisionJournalService';
import { computeContentHash } from '../engine/externalPlanHash';
import type { DecisionJournalEntry } from '../engine/models';
import type { SessionDefinitionHeader } from '../services/sessionDefinitionService';
import type { VisualFixture } from './fixtures';

/**
 * The production pages import singleton services directly. The visual-only entry point
 * replaces just their I/O methods before React renders, allowing the actual UI to run
 * against stable synthetic inputs without authenticating or reading Firestore.
 */
export function installVisualServices(fixture: VisualFixture): void {
  let journalEntry: DecisionJournalEntry | null = fixture.decisionJournalEntry ?? null;
  const visualScheduleOverlays = [...(fixture.input.scheduleOverlays ?? [])];

  // Phase 9.4: visual fixtures model canonical DailyDecisionInput, while the composer now
  // returns a composition-only extension carrying normalized/compact history evidence.
  // Visual review has no Firestore history source, so represent that honestly as missing.
  // Schedule overlays are decision-affecting and therefore need an explicit AVAILABLE
  // source state even when the fixture intentionally contains none.
  decisionComposer.composeDailyDecisionInput = async () => ({
    ...fixture.input,
    scheduleOverlays: visualScheduleOverlays,
    sourceStates: {
      recoverySnapshot: fixture.input.sourceStates?.recoverySnapshot
        ?? (fixture.input.recoverySnapshot ? { status: 'AVAILABLE', revision: null } : { status: 'MISSING' }),
      subjectiveCheckin: fixture.input.sourceStates?.subjectiveCheckin
        ?? (fixture.input.subjectiveCheckin ? { status: 'AVAILABLE', revision: null } : { status: 'MISSING' }),
      activeGoals: fixture.input.sourceStates?.activeGoals ?? { status: 'AVAILABLE', revision: null },
      trainingSettings: fixture.input.sourceStates?.trainingSettings ?? { status: 'AVAILABLE', revision: null },
      preferences: fixture.input.sourceStates?.preferences
        ?? (fixture.input.preferences ? { status: 'AVAILABLE', revision: null } : { status: 'MISSING' }),
      trainingIntentProfile: fixture.input.sourceStates?.trainingIntentProfile
        ?? (fixture.input.trainingIntentProfile ? { status: 'AVAILABLE', revision: null } : { status: 'MISSING' }),
      scheduleOverlays: { status: 'AVAILABLE', revision: null },
    },
    subjectiveBaseline: null,
    subjectiveHistoryState: { status: 'MISSING' },
    subjectiveHistoryIssues: [],
    // Same "no Firestore history source" honesty as subjectiveHistoryState above -- visual
    // review has no prior-day check-in to derive a carry from (issue #680).
    carriedRegionRestrictions: [],
  });

  checkinService.getCheckin = async () => fixture.checkin;
  // SessionRunner's red-flag launch gate (#1167) reads the state form and holds every start
  // control while it is pending. Left unstubbed it reached the real Firestore SDK and could
  // stay pending past the capture timeout, hiding "Start Session" in the runner captures.
  checkinService.getCheckinState = async () => (fixture.checkin
    ? { status: 'AVAILABLE', data: fixture.checkin, revision: null }
    : { status: 'MISSING' });
  checkinService.getCheckinsInRangeState = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  checkinService.upsertTodayCheckin = async (_userId, update) => ({
    ...(fixture.checkin ?? { userId: fixture.input.userId, date: fixture.input.date }),
    ...update,
  }) as Awaited<ReturnType<typeof checkinService.upsertTodayCheckin>>;

  // DailyCheckin reads optional D-1 nutrition context during initialisation. Keep visual
  // scenarios deterministic and offline; the production service would otherwise wait on
  // Firestore and leave the check-in in its loading state.
  nutritionService.getNutritionDaysState = async () => ({ status: 'MISSING' });
  nutritionService.subscribeToNutritionDays = (_userId, _startDate, _endDate, onUpdate) => {
    onUpdate([]);
    return () => {};
  };

  recoverySnapshotService.getRecoverySnapshotByDate = async () => fixture.recovery;
  recoverySnapshotService.getRecoverySnapshotState = async () => (
    fixture.recovery
      ? { status: 'AVAILABLE', data: fixture.recovery, revision: null }
      : { status: 'MISSING' }
  );
  garminConnectionService.getConnectionState = async () => ({ state: 'connected', linkedAt: fixture.input.date });
  garminConnectionService.subscribeToGarminConnection = (_userId, callback) => {
    callback({ state: 'connected', linkedAt: fixture.input.date });
    return () => {};
  };
  garminSyncRequestService.subscribeToRequest = () => () => {};
  garminSyncRequestService.requestSync = async () => new Date().toISOString();
  garminSyncRequestService.requestActivityDetails = async () => new Date().toISOString();
  garminSyncRequestService.getRequest = async () => null;
  activityOverrideService.getAllOverrides = async () => ({});
  activityOverrideService.getOverride = async () => null;
  activityOverrideService.getOverridesSinceState = async () => ({ status: 'AVAILABLE', data: {}, revision: null });
  activityOverrideService.saveOverride = async () => true;
  activityOverrideService.deleteOverride = async () => true;
  const lapAnnotations: Record<string, Record<string, LapAnnotation>> = {};
  const activityAnnotations: Record<string, ActivityAnnotation> = {};
  activityAnnotationService.getLapAnnotations = async (_userId, activityId) => ({ ...lapAnnotations[activityId] });
  activityAnnotationService.saveLapAnnotation = async (_userId, activityId, lapIndex, values) => {
    const annotations = lapAnnotations[activityId] ??= {};
    if (values.averagePowerWatts === null && values.rpe === null) delete annotations[String(lapIndex)];
    else annotations[String(lapIndex)] = { ...values, source: 'manual' };
  };
  activityAnnotationService.getActivityAnnotation = async (_userId, activityId) => activityAnnotations[activityId] ?? null;
  activityAnnotationService.saveActivityAnnotation = async (_userId, activityId, values) => {
    activityAnnotations[activityId] = { ...values, source: 'manual' };
  };
  activityService.getActivitiesInRange = async () => ({
    status: 'AVAILABLE', data: fixture.activities, revision: null,
  });

  goalService.listGoals = async () => fixture.goals;
  goalService.listUnreadableGoalIds = async () => [];
  goalService.getActiveGoals = async () => fixture.goals;

  preferencesService.getPreferences = async () => fixture.preferences;
  preferencesService.initializeDefaultPreferences = async () => fixture.preferences;
  preferencesService.upsertPreferences = async (_userId, updates) => ({ ...fixture.preferences, ...updates });

  trainingSettingsService.getTrainingSettings = async () => fixture.settings;
  trainingSettingsService.peekTrainingSettingsState = async () => ({ status: 'AVAILABLE', data: fixture.settings, revision: null });
  flagEvaluationRepository.getInRangeState = async () => ({
    status: 'AVAILABLE',
    data: await Promise.all((fixture.flags ?? []).map(evaluation => buildFlagEvaluationRevision({
      userId: fixture.input.userId,
      observedOn: fixture.input.date,
      evaluatedAt: `${fixture.input.date}T08:00:00+02:00`,
      evaluation,
    }))),
    revision: null,
  });
  trainingSettingsService.updateTrainingSettings = async (_userId, update) => ({
    ...fixture.settings,
    ...update,
    equipment: { ...fixture.settings.equipment, ...update.equipment },
    guardrails: { ...fixture.settings.guardrails, ...update.guardrails },
    defaults: { ...fixture.settings.defaults, ...update.defaults },
    preferences: { ...fixture.settings.preferences, ...update.preferences },
    migration: { ...fixture.settings.migration, ...update.migration },
  });
  trainingIntentProfileService.getProfileState = async () => (
    fixture.input.trainingIntentProfile
      ? { status: 'AVAILABLE', data: fixture.input.trainingIntentProfile, revision: null }
      : { status: 'MISSING' }
  );
  trainingIntentProfileService.upsert = async (_userId, profile) => ({
    ...profile,
    userId: fixture.input.userId,
    createdAt: fixture.input.date,
    updatedAt: fixture.input.date,
  });

  scheduleOverlayService.getOverlaysInRangeState = async () => ({
    status: 'AVAILABLE', data: visualScheduleOverlays, revision: null,
  });
  scheduleOverlayService.listOverlays = async () => visualScheduleOverlays.map((overlay, index) => ({
    ...overlay,
    id: overlay.id ?? `visual-overlay-${index + 1}`,
  }));
  fixedActivityService.getActivitiesInRangeState = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  planBlockService.getBlocksInRangeState = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  intentBlockService.getActiveBlocks = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  intentBlockService.getActiveBlocksWithDiagnostics = async () => ({ blocks: [], unreadableCount: 0, truncated: false });
  intentBlockService.listBlockIds = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  intentBlockService.getHeaderState = async () => ({ status: 'MISSING' });
  intentBlockService.getRevisionState = async () => ({ status: 'MISSING' });
  scheduleWindowService.getWindowsForDateState = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  scheduleWindowService.getWindowsForDate = async () => [];
  scheduleWindowService.listAll = async () => [];
  scheduleWindowService.getWindow = async () => null;
  const plan = fixture.externalPlan;
  externalPlanService.listPlanIds = async () => (plan
    ? { status: 'AVAILABLE', data: [plan.planId], revision: null }
    : { status: 'AVAILABLE', data: [], revision: null });
  externalPlanService.getHeaderState = async () => {
    if (!plan) return { status: 'MISSING' };
    const contentHash = await computeContentHash(plan);
    return {
      status: 'AVAILABLE',
      revision: contentHash,
      data: {
        userId: fixture.input.userId, planId: plan.planId, revision: plan.revision, title: plan.title,
        startDate: plan.startDate, weekCount: plan.weekCount, contentHash,
        importedAt: fixture.input.date, supersededFrom: null, updatedAt: fixture.input.date,
      },
    };
  };
  externalPlanService.getRevisionState = async () => (plan
    ? { status: 'AVAILABLE', data: plan, revision: String(plan.revision) }
    : { status: 'MISSING' });
  externalPlanService.getActivationState = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  externalPlanService.getPlacementState = async () => ({ status: 'MISSING' });
  externalPlanService.savePlacement = async (_userId, placement) => ({
    ...placement, userId: fixture.input.userId, updatedAt: fixture.input.date,
  });

  recommendationService.getRecommendation = async () => null;
  recommendationService.getRecommendationsInRange = async () => ({ status: 'AVAILABLE', data: [], revision: null });
  recommendationService.saveRecommendation = async () => null;

  strengthSessionService.getSessionsInRange = async () => ({
    sessions: fixture.strengthSession ? [fixture.strengthSession] : [],
    invalidRecords: 0,
  });
  strengthHistoryReadService.getSessionsInRange = async () => ({
    sessions: fixture.strengthSession ? [fixture.strengthSession] : [],
    invalidRecords: 0,
  });
  strengthSessionService.findActiveSession = async () => fixture.strengthSession ?? null;
  strengthSessionService.getSessionState = async () => (
    fixture.strengthSession
      ? { status: 'AVAILABLE', data: fixture.strengthSession, revision: null }
      : { status: 'MISSING' }
  );
  strengthSessionService.observeSession = (_userId, _sessionId, listener) => {
    if (fixture.strengthSession) {
      listener({ status: 'AVAILABLE', data: fixture.strengthSession, revision: null }, false);
    } else {
      listener({ status: 'MISSING' }, false);
    }
    return () => {};
  };
  strengthSessionService.saveExercises = async () => {};
  strengthSessionService.startSession = async () => fixture.strengthSession ?? {
    userId: fixture.input.userId,
    sessionId: 'visual-strength-session-new',
    date: fixture.input.date,
    startedAt: fixture.input.date,
    updatedAt: fixture.input.date,
    state: 'in_progress',
    exercises: [],
    schemaVersion: 1,
  };
  strengthSessionService.transitionState = async (_userId, _sessionId, next) => ({
    ...(fixture.strengthSession ?? {
      userId: fixture.input.userId,
      sessionId: 'visual-strength-session-new',
      date: fixture.input.date,
      startedAt: fixture.input.date,
      exercises: [],
      schemaVersion: 1,
    }),
    state: next,
    updatedAt: fixture.input.date,
  });

  // The general session runner owns its execution records independently of the
  // retired Strength-session service. Keep visual scenarios local and repeatable.
  sessionExecutionService.findInProgressExecution = async () => fixture.resumeExecution ?? null;
  sessionExecutionService.getResumeDiaryState = async () => ({ status: 'ready', entries: [], lastDeletedEntry: null, queuedReceiptCount: 0, failedReceiptCount: 0 });
  sessionExecutionService.getTerminalExecutions = async () => [];
  sessionExecutionService.watchDiarySync = () => () => {};
  sessionExecutionService.watchEntries = () => () => {};
  sessionExecutionService.getEntries = async () => [];
  sessionExecutionService.getExecutionsInRange = async () => ({ executions: [], invalidRecords: 0 });
  sessionExecutionService.getExecution = async () => ({ status: 'MISSING' });
  performedTrainingOccurrenceRepository.queryActiveInDateWindow = async () => [];
  performedTrainingOccurrenceRepository.getById = async () => null;
  performedTrainingOccurrenceRepository.getBySourceKey = async () => null;
  sessionExecutionService.startExecution = async (_userId, executionId, params) => ({
    userId: fixture.input.userId,
    executionId,
    sessionSource: params.sessionSource,
    ...(params.occurrenceId ? { occurrenceId: params.occurrenceId } : {}),
    ...(params.prescriptionHash ? { prescriptionHash: params.prescriptionHash } : {}),
    date: params.date,
    startedAt: fixture.input.date,
    updatedAt: fixture.input.date,
    state: 'in_progress' as const,
    schemaVersion: 1,
  });
  sessionExecutionService.logEntry = async () => {};
  sessionExecutionService.correctEntry = async () => {};
  sessionExecutionService.deleteEntry = async () => {};
  sessionExecutionService.transitionExecution = async () => {};
  const savedTemplateHeaders: SessionDefinitionHeader[] = (fixture.savedTemplates ?? []).map(({ definition, status }, index) => ({
    userId: fixture.input.userId,
    definitionId: definition.id,
    title: definition.title,
    latestRevision: definition.revision,
    ...(definition.dominantModality ? { dominantModality: definition.dominantModality } : {}),
    status,
    ...(status === 'archived' ? { archivedAt: fixture.input.date } : {}),
    createdAt: fixture.input.date,
    updatedAt: `${fixture.input.date}T0${index}:00:00.000+02:00`,
  }));
  sessionDefinitionService.listDefinitionHeaders = async () => ({ status: 'AVAILABLE', data: savedTemplateHeaders, revision: null });
  sessionDefinitionService.getDefinitionRevision = async (_userId, definitionId, revision) => {
    const saved = fixture.savedTemplates?.find(candidate => (
      candidate.definition.id === definitionId && candidate.definition.revision === revision
    ));
    return saved
      ? { status: 'AVAILABLE', data: saved.definition, revision: String(revision) }
      : { status: 'MISSING' };
  };
  // Home persists the content-addressed catalog prescription before exposing its Start CTA.
  // Keep that evidence write inside the visual harness rather than waiting on real Firestore.
  executionPrescriptionService.savePrescription = async () => {};

  const visualOccurrences = new Map<string, SessionOccurrence>();
  const sortOccurrences = <T extends SessionOccurrence>(occurrences: T[]): T[] => occurrences.sort((a, b) =>
    (a.placementOrder ?? 0) - (b.placementOrder ?? 0)
    || a.occurrenceId.localeCompare(b.occurrenceId));

  sessionOccurrenceService.getReplaceOccurrenceForDate = async () => null;
  sessionOccurrenceService.getAdditionalOccurrencesForDate = async () => [];
  sessionOccurrenceService.getOccurrencesForDate = async (_userId, date) => {
    return sortOccurrences(Array.from(visualOccurrences.values()).filter(occ => occ.date === date));
  };
  sessionOccurrenceService.getExternalPlanOccurrencesForDate = async (_userId, date) => {
    return sortOccurrences(Array.from(visualOccurrences.values()).filter(
      (occ): occ is ExternalPlanSessionOccurrence => (
        occ.date === date
        && occ.authority === 'external_plan'
        && occ.state !== 'superseded'
        && occ.state !== 'skipped'
      ),
    ));
  };
  sessionOccurrenceService.getOrCreateExternalPlanOccurrence = async (userId, date, externalPlanRef, options = {}) => {
    const occurrenceId = `visual-external-occurrence-${externalPlanRef.sessionId}`;
    const existing = visualOccurrences.get(occurrenceId);
    if (existing) {
      return existing;
    }
    const occurrence: SessionOccurrence = {
      userId,
      occurrenceId,
      date,
      authority: 'external_plan',
      externalPlanRef,
      state: 'scheduled',
      ...(options.placementOrder !== undefined ? { placementOrder: options.placementOrder } : {}),
      ...(options.windowBinding !== undefined ? { windowBinding: options.windowBinding } : {}),
      createdAt: fixture.input.date,
      updatedAt: fixture.input.date,
    };
    visualOccurrences.set(occurrenceId, occurrence);
    return occurrence;
  };
  sessionOccurrenceService.claimOccurrenceLaunch = async (_userId, occurrenceId, nowOrOptions) => {
    const existing = visualOccurrences.get(occurrenceId);
    if (!existing) {
      throw new Error(`Occurrence ${occurrenceId} not found.`);
    }
    if (existing.state !== 'scheduled') {
      throw new Error(`Occurrence ${occurrenceId} cannot be claimed; state is '${existing.state}', expected 'scheduled'.`);
    }
    const now = (typeof nowOrOptions === 'string' ? nowOrOptions : nowOrOptions?.now) ?? fixture.input.date;
    const activeOccurrence: SessionOccurrence = {
      ...existing,
      state: 'active',
      updatedAt: now,
    };
    visualOccurrences.set(occurrenceId, activeOccurrence);
    return activeOccurrence;
  };
  sessionOccurrenceService.releaseOccurrenceClaim = async (_userId, occurrenceId, options = {}) => {
    const existing = visualOccurrences.get(occurrenceId);
    if (!existing) return null;
    if (existing.state !== 'active') return existing;
    const releasedOccurrence: SessionOccurrence = {
      ...existing,
      state: 'scheduled',
      updatedAt: options.now ?? fixture.input.date,
    };
    visualOccurrences.set(occurrenceId, releasedOccurrence);
    return releasedOccurrence;
  };
  sessionOccurrenceService.getOccurrence = async (_userId, occurrenceId) => {
    const occ = visualOccurrences.get(occurrenceId);
    return occ
      ? { status: 'AVAILABLE', data: occ, revision: null }
      : { status: 'MISSING' };
  };
  sessionOccurrenceService.saveOccurrence = async (occurrence: SessionOccurrence) => {
    visualOccurrences.set(occurrence.occurrenceId, occurrence);
  };

  decisionJournalService.getEntryState = async () => (
    journalEntry
      ? { status: 'AVAILABLE', data: journalEntry, revision: null }
      : { status: 'MISSING' }
  );
  decisionJournalService.getEntry = async () => journalEntry;
  decisionJournalService.recordActualVerdict = async (_userId, _date, actualVerdict) => {
    journalEntry = {
      ...(journalEntry ?? {
        userId: fixture.input.userId,
        date: fixture.input.date,
        externalVerdict: 'proceed' as const,
        sawEngineVerdictFirst: false,
        schemaVersion: 1 as const,
        createdAt: fixture.input.date,
      }),
      actualVerdict,
      updatedAt: fixture.input.date,
    };
    return journalEntry;
  };
  decisionJournalService.recordMorningEntry = async () => {
    journalEntry = {
      userId: fixture.input.userId,
      date: fixture.input.date,
      externalVerdict: 'proceed',
      sawEngineVerdictFirst: false,
      schemaVersion: 1,
      createdAt: fixture.input.date,
      updatedAt: fixture.input.date,
    };
    return journalEntry;
  };

  recommendationService.getAdherenceStats = async () => ({
    totalRecommendations: 14,
    answered: 12,
    awaitingResponse: 2,
    followedCount: 9,
    modifiedCount: 2,
    skippedCount: 1,
    followedRate: 75,
    byMode: {
      train: { total: 8, followedRate: 88 },
      modify: { total: 4, followedRate: 50 },
      recover: { total: 2, followedRate: 100 },
    },
  });
}
