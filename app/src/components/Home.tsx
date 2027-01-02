import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { decisionComposer, type ComposedDailyDecisionInput } from '../engine/composer';
import { evaluateNextDayPlanWithIntent, adjustSessionRecommendation, evaluateReadinessAndSafetyEnvelope } from '../engine/rules';
import { createTrainingHistoryReplayRecorder } from '../engine/historyReplayCapture';
import type { DecisionContextRecord } from '../engine/decisionContext';
import { evaluateSameDayRecommendation } from '../engine/sameDayRecommendation';
import type { SameDayRecommendationInputs } from '../engine/sameDayRecommendation';
import { mapSnapshotToEngineInput, mapCheckinToSubjectiveInput, mapContextFromGoalsAndTrainingSettings, mapGoalsToUserEvents } from '../engine/adapters';
import { generateWeekAheadPlanWithIntent, type WeekAheadPlan } from '../engine/planner';
import { DEFAULT_OPERATIONAL_HISTORY_WINDOW_DAYS, mechanicalEvidenceRequiredFor, prepareTrainingHistorySnapshot, resolvePerformedTrainingFactsCoverageDescriptor } from '../engine/trainingIntent';
import { resolveMechanicalCheckinHistory } from '../engine/mechanicalCheckinHistory';
import type { TrainingHistorySnapshot } from '../engine/trainingHistorySnapshot';
import { buildRecommendationAudit } from '../engine/provenance';
import { evaluatePeriodizationPhase, getDaysToEvent } from '../engine/periodization';
import { resolvePlanningContext } from '../engine/planningMode';
import { resolveExecutionDose } from '../engine/dose';
import { resolveAvailability } from '../engine/schedule';
import { adjudicateAuthoredSession, createAuthoredSessionTemplate, estimateAuthoredSessionSystemicCost } from '../engine/authoredSessionGates';
import type { AuthoredPlanBlock, Recommendation, NextDayPotentialPlan, DailyRecommendation, DailyRecommendationWithVerdict, DecisionJournalEntry, FixedActivity } from '../engine/models';
import { isManualOccurrence, type SessionReferenceBinding } from '../sessions/models';
import { sessionOccurrenceService } from '../services/sessionOccurrenceService';
import type { DataState } from '../engine/dataState';
import { recommendationService } from '../services/recommendationService';
import { getPerformedTrainingFactsInRange } from '../training-occurrence/performedTrainingFactsService';
import { prepareAuthoredOccurrenceLaunch, prepareCatalogSessionLaunch, prepareExternalPlanSessionLaunch } from '../services/sessionAuthoringService';
import { isBundleCapableExternalPlan } from '../sessions/externalPlanV2';
import { canLaunchExternalPlanSession } from '../sessions/sessionLaunch';
import { resolveSessionDefinition } from '../sessions/sessionDefinitionResolver';
import { fixedActivityService } from '../services/fixedActivityService';
import { scheduleWindowService } from '../services/scheduleWindowService';
import { computeDailyLedger } from '../engine/dailyLedger';
import { pendingFixedActivityLedgerEntries } from '../engine/fixedActivityLedger';
import { planBlockService } from '../services/planBlockService';
import { intentBlockService } from '../services/intentBlockService';
import { deriveDurationOverridesForDate } from '../engine/confirmedProgressionOverrides';
import { decisionJournalService } from '../services/decisionJournalService';
import { resolveEngineShadowVerdict } from '../engine/shadowAgreement';
import { getPreviousLocalDateString, addDaysToLocalDateString } from '../utils/localDate';
import { resolveWorkoutPrescription } from '../workouts';
import type { CapabilityMaintenanceResult } from '../engine/capabilityMaintenance';

function formatEventTiming(daysToEvent: number | null): string {
  if (daysToEvent === 0) return 'Today';
  if (daysToEvent === null) return '';
  return daysToEvent > 0 ? `In ${daysToEvent} days` : `${Math.abs(daysToEvent)} days ago`;
}
import {
  activeExternalPlanService,
  buildIntradayMemberState,
  externalPlanContextForDate,
  externalRestContextForDate,
  resolveIntradayBundlePlacement,
  intradayBundlePlacementReplayInputs,
  type ActiveExternalPlan,
  type GovernedPlanDay,
  type IntradayBundlePlacementContext,
} from '../services/activeExternalPlanService';
import {
  adjudicateIntradayBundleMembers,
  type IntradayBundleMemberStatus,
} from '../services/intradayBundleMemberAdjudication';
import { recordIntradayBundlePlacement, recordIntradayBundlePlacementAudit } from '../services/intradayBundlePlacementAuditService';
import type { LedgerCeilings, LedgerEntry } from '../engine/dailyLedger';
import { POLICY_VERSION } from '../engine/policy';
import { checkinService } from '../services/checkinService';
import { sessionExecutionService } from '../services/sessionExecutionService';
import { sessionResponseService } from '../services/sessionResponseService';
import {
  relevantFollowupRegions,
  resolvePendingNextMorningFollowups,
  type SessionFollowupRegions,
} from '../responses/followupSchedule';
import { EXERCISES_BY_ID } from '../workouts/exercises';
import { AdherencePrompt, type AdherenceAnswer } from './AdherencePrompt';
import { DecisionJournalCard } from './DecisionJournalCard';
import { MinimumSafetyCheckin } from './MinimumSafetyCheckin';
import { WeekAheadStrip } from './WeekAheadStrip';
import { LaterDayFollowupCard, type LaterDayFollowupTarget } from './session/LaterDayFollowupCard';
import { GarminSyncNowButton } from './GarminSyncNowButton';
import { DataConfidenceIndicator } from './DataConfidenceIndicator';
import { MorningDecisionCard } from './MorningDecisionCard';
import { PlanNotice, type PlanChanges } from './PlanNotice';
import { LedgerTodayCard } from './LedgerTodayCard';
import { HealthAnomalyCard } from './HealthAnomalyCard';
import type { HealthAnomalyAssessmentRevision } from '../derived/flags/illnessAnomaly/healthAnomalyModels';
import { resolvePlanningAuthorityMode } from '../ledger/planningAuthorityMode';
import { hasRecordedRedFlag } from '../ledger/redFlagPause';
import { AdditionalSessionsCard } from './session/AdditionalSessionsCard';
import { TodayImportedSessionsCard } from './session/TodayImportedSessionsCard';
import { recordPredecessorConfirmation } from './session/predecessorConfirmationAction';
import type { PredecessorConfirmationPrompt } from '../services/predecessorConfirmationGate';
import {
  claimIntradayMemberLaunch,
  releaseIntradayMemberClaim,
  StaleDecisionError,
  type DashboardInputRevision,
} from '../services/intradayLaunchClaim';
import { ActivityReclassificationModal } from './ActivityReclassificationModal';
import { assembleMorningDecisionEvidence } from '../engine/decisionEvidence';
import { recoverySnapshotService } from '../services/recoverySnapshotService';
import { garminConnectionService } from '../services/garminConnectionService';
import { activityOverrideService } from '../services/activityOverrideService';
import { activityService } from '../services/activityService';
import { usabilityMetrics } from '../utils/usabilityMetrics';
import { TEMPLATES, TEMPLATES_BY_ID } from '../engine/templates';
import { applyStimulusMatchedAlternative, findStimulusMatchedAlternatives } from '../engine/sessionAlternatives';
import type { ActivityOverride, DailyRecoverySnapshot, NormalizedGarminActivity } from '../engine/models';
import {
  resolveDecisionCompositionRepairState,
  resolveDecisionSourceRepairState,
  type ErrorRepairAction,
} from './errorRepairAction';
import { loadRequiredDashboardSource, loadSecondaryDashboardData } from './dashboardLoadBoundary';
import { useAutoGarminSync } from '../hooks/useAutoGarminSync';
import { resolveWearablePlanningMode } from '../utils/wearablePlanningGate';
import {
  canGenerateNormalRecommendation,
  createProvisionalSafetyRecommendation,
  getMinimumSafetyCheckinStatus,
} from '../engine/safetyCheckin';
import './Home.css';

import type { Screen } from '../types/navigation';
import type { IntentBlock } from '../engine/blockIntent';

interface HomeProps {
  userId: string;
  onNavigate: (screen: Screen) => void;
  onViewData?: () => void;
  onCapabilityMaintenanceResolved?: (userId: string, date: string, result: CapabilityMaintenanceResult | null) => void;
  healthAnomalyRevision?: HealthAnomalyAssessmentRevision | null;
  /** Completion observed by App when checking for a foreground prompt. */
  checkinComplete?: boolean;
  /** Coach changes and automatic moves (ADR-0055); absent for accounts that use neither. */
  planChanges?: PlanChanges;
  /** Launches today's immutable session binding through the source-neutral runner. */
  onStartSession?: (binding: SessionReferenceBinding, options?: { allowDuplicateCompleted?: boolean }) => void | Promise<void>;
}

function verifySessionBindingReplay(userId: string, saved: DailyRecommendation | null): void {
  if (!saved || (!saved.primarySession && !saved.additionalSessions)) return;
  import('../engine/replay')
    .then(({ replayRecommendationAuditAgainstSessions }) => replayRecommendationAuditAgainstSessions(userId, saved))
    .then(result => {
      if (!result.reproducible) {
        console.warn(`Recommendation for ${saved.date} does not replay against its stored session bindings:`, result.errors);
      }
    })
    .catch(err => console.warn(`Failed to verify session-binding replay for ${saved.date}:`, err));
}

/**
 * Loads and renders today's coaching dashboard. Required same-day evidence remains
 * fail-closed, while non-authoritative forecast failures are isolated so they cannot
 * hide an otherwise valid current-day decision.
 */
export function Home({ userId, onNavigate, onViewData, onStartSession, onCapabilityMaintenanceResolved, healthAnomalyRevision, checkinComplete, planChanges }: HomeProps) {
  const WEEK_AHEAD_DAYS = 7;
  const [decisionInput, setDecisionInput] = useState<ComposedDailyDecisionInput | null>(null);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);
  const [intentBlocks, setIntentBlocks] = useState<readonly IntentBlock[]>([]);
  const [decisionContextCapture, setDecisionContextCapture] = useState<{
    evaluatedAt: string;
    evaluatorInputs: SameDayRecommendationInputs;
    trainingHistoryReplay?: DecisionContextRecord['trainingHistoryReplay'];
    performedTrainingFacts: Exclude<TrainingHistorySnapshot['performedTrainingFacts'], undefined> | null;
  } | null>(null);
  const [adjustmentDirection, setAdjustmentDirection] = useState<'easier' | 'harder' | null>(null);
  const [nextDayPlan, setNextDayPlan] = useState<NextDayPotentialPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorRepairTargets, setErrorRepairTargets] = useState<ErrorRepairAction[]>([]);
  const [pendingAdherence, setPendingAdherence] = useState<{ date: string; recommendation: DailyRecommendation } | null>(null);
  const [recommendationRevealed, setRecommendationRevealed] = useState(false);
  const [todaysJournalEntry, setTodaysJournalEntry] = useState<DecisionJournalEntry | null>(null);
  const [historySnapshot, setHistorySnapshot] = useState<TrainingHistorySnapshot | null>(null);
  const [yesterdaySnapshot, setYesterdaySnapshot] = useState<DailyRecoverySnapshot | null>(null);
  const [yesterdayRecommendation, setYesterdayRecommendation] = useState<DailyRecommendation | null>(null);
  const [activeAlternativeId, setActiveAlternativeId] = useState<string | null>(null);
  const [activityOverrides, setActivityOverrides] = useState<Record<string, ActivityOverride>>({});
  const [reclassifyModalOpen, setReclassifyModalOpen] = useState(false);
  const [recentActivities, setRecentActivities] = useState<NormalizedGarminActivity[]>([]);
  const [activeExternalPlan, setActiveExternalPlan] = useState<ActiveExternalPlan | null>(null);
  /** The outlook's plan per date, or 'unavailable' when that read failed; null before it loads. */
  const [externalPlanDays, setExternalPlanDays] = useState<GovernedPlanDay[] | 'unavailable' | null>(null);
  const [bundleMemberStatuses, setBundleMemberStatuses] = useState<IntradayBundleMemberStatus[]>([]);
  /** The four dashboard-owned fingerprint fields from the evaluation that produced
   * `bundleMemberStatuses`. Kept so the launch claim can prove nothing they cover moved
   * between that evaluation and the tap (plan step 11); cleared alongside the statuses. */
  const [bundleMemberInputRevision, setBundleMemberInputRevision] = useState<DashboardInputRevision | null>(null);
  const [additionalSessionNotice, setAdditionalSessionNotice] = useState<string | null>(null);
  const [hasPendingNextMorningFollowup, setHasPendingNextMorningFollowup] = useState(false);
  const pendingAdherenceRef = useRef(pendingAdherence);
  useEffect(() => { pendingAdherenceRef.current = pendingAdherence; }, [pendingAdherence]);

  const handlePendingAdherenceResolved = useCallback((answer: AdherenceAnswer) => {
    const resolved = pendingAdherenceRef.current;
    setPendingAdherence(null);
    if (resolvePlanningAuthorityMode(decisionInput?.preferences) === 'ledger') return;
    if (answer.followed === true && resolved) {
      decisionJournalService.getEntry(userId, resolved.date)
        .then(existing => {
          if (!existing || existing.actualVerdict) return;
          const persisted = resolved.recommendation as DailyRecommendationWithVerdict;
          const exactVerdict = persisted.engineVerdict ?? resolveEngineShadowVerdict(persisted.mode);
          if (exactVerdict === 'advisory') return;
          return decisionJournalService.recordActualVerdict(userId, resolved.date, exactVerdict);
        })
        .catch(err => console.warn('Failed to sync decision journal actualVerdict from adherence:', err));
    }
  }, [userId, decisionInput?.preferences]);
  const handleJournalEntryChange = useCallback((entry: DecisionJournalEntry | null) => setTodaysJournalEntry(entry), []);
  const handleRevealRecommendation = useCallback(() => setRecommendationRevealed(true), []);
  const dashboardRequest = useRef(0);

  useEffect(() => {
    if (!decisionInput) {
      setHasPendingNextMorningFollowup(false);
      return;
    }
    let cancelled = false;
    const today = decisionInput.date;
    const yesterday = getPreviousLocalDateString(today);

    (async () => {
      try {
        const [todayCheckin, yesterdayCheckin] = await Promise.all([
          checkinService.getCheckin(userId, today),
          checkinService.getCheckin(userId, yesterday),
        ]);

        const sessionDerived: SessionFollowupRegions[] = [];
        try {
          const { executions } = await sessionExecutionService.getExecutionsInRange(userId, yesterday, today);
          for (const { execution, entries } of executions) {
            if (execution.state === 'in_progress') continue;
            const exerciseIds: string[] = [];
            for (const entry of entries) {
              if (entry.exerciseRef?.kind === 'catalog') exerciseIds.push(entry.exerciseRef.exerciseId);
            }
            const facets = exerciseIds
              .map(id => EXERCISES_BY_ID.get(id)?.facets)
              .filter((facet): facet is NonNullable<typeof facet> => !!facet);
            const regions = relevantFollowupRegions(facets);
            if (regions.length === 0) continue;
            sessionDerived.push({
              sessionRef: { kind: 'execution', id: execution.executionId, date: execution.date },
              regions,
            });
          }
        } catch {
          // Keep manual tissue follow-up detection available even if execution history is
          // temporarily unavailable. Check-in follows the same fail-soft M5.2 rule.
        }

        if (cancelled) return;
        setHasPendingNextMorningFollowup(resolvePendingNextMorningFollowups(
          yesterdayCheckin?.tissueResponses,
          todayCheckin?.tissueResponses,
          sessionDerived,
        ).length > 0);
      } catch {
        if (!cancelled) setHasPendingNextMorningFollowup(false);
      }
    })();

    return () => { cancelled = true; };
  }, [userId, decisionInput]);

  // M5.2: same-day "later_day" follow-up -- distinct from the next-morning tissue prompt
  // above, which the check-in model has no same-day field for. Gated on M3.5 tissue-tag
  // relevance (relevantFollowupRegions) so an ordinary easy session with nothing
  // tissue-relevant in it never nags; only offered once per execution per mount
  // (dismissedLaterDayKeys), and never for a window a SessionResponse already answers.
  const [laterDayFollowup, setLaterDayFollowup] = useState<LaterDayFollowupTarget | null>(null);
  const [dismissedLaterDayKeys, setDismissedLaterDayKeys] = useState<Set<string>>(new Set());
  const [laterDayFollowupRevision, setLaterDayFollowupRevision] = useState(0);

  useEffect(() => {
    if (!decisionInput) {
      setLaterDayFollowup(null);
      return;
    }
    let cancelled = false;
    const today = decisionInput.date;
    const tomorrow = addDaysToLocalDateString(today, 1);
    (async () => {
      try {
        const { executions } = await sessionExecutionService.getExecutionsInRange(userId, today, tomorrow);
        const finished = executions
          .filter(item => item.execution.state !== 'in_progress')
          .sort((a, b) => (b.execution.completedAt ?? b.execution.updatedAt).localeCompare(a.execution.completedAt ?? a.execution.updatedAt));

        for (const { execution, entries } of finished) {
          const key = `execution:${execution.executionId}`;
          if (dismissedLaterDayKeys.has(key)) continue;

          const exerciseIds: string[] = [];
          for (const entry of entries) {
            if (entry.exerciseRef?.kind === 'catalog') exerciseIds.push(entry.exerciseRef.exerciseId);
          }
          const facets = exerciseIds
            .map(id => EXERCISES_BY_ID.get(id)?.facets)
            .filter((facet): facet is NonNullable<typeof facet> => !!facet);
          if (relevantFollowupRegions(facets).length === 0) continue;

          const existing = await sessionResponseService.getResponseForWindow(
            userId,
            { kind: 'execution', id: execution.executionId },
            'later_day',
          );
          if (existing) continue;

          if (!cancelled) {
            setLaterDayFollowup({
              sourceSession: { kind: 'execution', id: execution.executionId, date: execution.date },
              ...(execution.occurrenceId ? { occurrenceId: execution.occurrenceId } : {}),
              date: execution.date,
              title: 'today’s session',
            });
          }
          return;
        }
        if (!cancelled) setLaterDayFollowup(null);
      } catch {
        if (!cancelled) setLaterDayFollowup(null);
      }
    })();
    return () => { cancelled = true; };
  }, [userId, decisionInput, dismissedLaterDayKeys, laterDayFollowupRevision]);

  const dismissLaterDayFollowup = useCallback(() => {
    setLaterDayFollowup(current => {
      if (current) setDismissedLaterDayKeys(prev => new Set(prev).add(`execution:${current.sourceSession.id}`));
      return null;
    });
  }, []);
  const handleLaterDayAnswered = useCallback(() => {
    setLaterDayFollowup(null);
    setLaterDayFollowupRevision(current => current + 1);
  }, []);
  const activeSettings = useMemo(() => {
    if (!decisionInput) return [];
    const { equipment, guardrails, defaults } = decisionInput.trainingSettings;
    const equipmentLabels: Record<keyof typeof equipment, string> = {
      free_weights: 'Free weights available', cable_machine: 'Cable machine available', treadmill: 'Treadmill available', indoor_bike: 'Stationary bike available', pullup_bar: 'Pull-up bar available', outdoor_bike: 'Outdoor bicycle available', swim_access: 'Pool / swim access available'
    };
    const guardrailLabels: Record<keyof typeof guardrails, string> = {
      avoid_high_impact: 'Block high-impact training', avoid_heavy_lower_body: 'Block heavy lower-body work', avoid_overhead_pressing: 'Block overhead pressing', avoid_heavy_spinal_loading: 'Block heavy spinal loading'
    };
    return [
      ...Object.entries(equipment).filter(([, enabled]) => enabled).map(([key]) => ({ label: equipmentLabels[key as keyof typeof equipment], kind: 'capability' })),
      ...Object.entries(guardrails).filter(([, enabled]) => enabled).map(([key]) => ({ label: guardrailLabels[key as keyof typeof guardrails], kind: 'guardrail' })),
      ...(defaults.environment === 'either' ? [] : [{ label: `${defaults.environment === 'indoor' ? 'Indoor' : 'Outdoor'} training only`, kind: 'guardrail' }]),
    ];
  }, [decisionInput]);

  // ⚡ Bolt: Memoize filtered guardrails to prevent redundant O(N) filtering on every render
  const activeGuardrails = useMemo(
    () => activeSettings.filter((setting) => setting.kind === 'guardrail'),
    [activeSettings]
  );
  const minimumSafetyStatus = useMemo(
    () => getMinimumSafetyCheckinStatus(decisionInput?.subjectiveCheckin),
    [decisionInput?.subjectiveCheckin],
  );
  const canGenerateNormalPlan = canGenerateNormalRecommendation(minimumSafetyStatus);

  const clearExternalPlanState = useCallback(() => {
    setActiveExternalPlan(null);
    setExternalPlanDays(null);
    // The member statuses and their fingerprint describe a plan that is no longer active;
    // leaving them would keep a Start control on screen for a placement that is gone.
    setBundleMemberStatuses([]);
    setBundleMemberInputRevision(null);
  }, []);

  const loadDashboardData = useCallback(async () => {
    const requestId = ++dashboardRequest.current;
    const isCurrent = () => requestId === dashboardRequest.current;
    let hasCurrentDecisionInput = false;
    try {
      setLoading(true);
      setError(null);
      setErrorRepairTargets([]);
      setHistorySnapshot(null);
      setDecisionContextCapture(null);
      const input = await decisionComposer.composeDailyDecisionInput(userId);
      if (!isCurrent()) return;
      hasCurrentDecisionInput = true;
      setDecisionInput(input);
      // ADR-0052 P2-2: the recovery/decision-source/sync gates below are engine
      // prerequisites, not ledger ones. In ledger mode they must neither block today's
      // imported plan nor surface engine repair copy, so they are skipped and the active
      // external plan still loads.
      const isLedgerModeLoad = resolvePlanningAuthorityMode(input.preferences) === 'ledger';

      const recoveryState = input.sourceStates?.recoverySnapshot;
      if (!isLedgerModeLoad && recoveryState && recoveryState.status !== 'AVAILABLE' && recoveryState.status !== 'MISSING') {
        setRecommendation(null);
        setNextDayPlan(null);
        clearExternalPlanState();
        if (recoveryState.status === 'INVALID') {
          // A malformed stored snapshot is fixed by re-ingesting, not by re-reading it --
          // offer a forced resync instead of a dead-end Retry.
          setErrorRepairTargets([{ kind: 'resync' }]);
        }
        setError(recoveryState.status === 'UNAVAILABLE'
          ? 'Recovery data is temporarily unavailable. Please retry before generating a plan.'
          : 'Recovery data needs repair before generating a plan.');
        return;
      }

      const decisionSourceFailure = isLedgerModeLoad ? null : resolveDecisionSourceRepairState(input.sourceStates);
      if (decisionSourceFailure) {
        setRecommendation(null);
        setNextDayPlan(null);
        clearExternalPlanState();
        setErrorRepairTargets(decisionSourceFailure.actions);
        setError(decisionSourceFailure.message);
        return;
      }

      if (!isLedgerModeLoad && !input.recoverySnapshot) {
        const connection = await garminConnectionService.getConnectionState(userId);
        if (!isCurrent()) return;
        const wearableMode = resolveWearablePlanningMode(false, connection.state);
        if (wearableMode === 'sync_required') {
          setRecommendation(null);
          setNextDayPlan(null);
          clearExternalPlanState();
          setErrorRepairTargets([{ kind: 'resync' }]);
          setError('Garmin is connected, but today\'s recovery data is missing. Sync before generating a plan.');
          return;
        }
        // 'unavailable' means the Garmin connection status genuinely could not be
        // determined (the reconciliation call itself failed) -- most commonly for an
        // account with no Garmin mirror doc at all, i.e. every non-Garmin user, on every
        // load, since nothing ever writes a 'disconnected' doc. Treating that as a hard
        // block made a transient backend hiccup (cold start, deploy, outage) block the
        // daily recommendation for exactly the users least likely to know what "Garmin
        // connection" even means. Fail open into the same subjective-only computation
        // 'subjective_only' already uses below -- GarminSyncBadge in the top nav keeps
        // showing "Status unavailable" so the uncertainty is still visible, just not
        // blocking.
      }

      const yesterday = getPreviousLocalDateString(input.date);
      const [
        yesterdayRec,
        yesterdaySnapState,
        todayAndTomorrowFixedActivities,
        todayAndTomorrowPlanBlocks,
        intentBlockRead,
        loadedOverrides,
        activitiesState,
      ] = await Promise.all([
        isLedgerModeLoad
          ? Promise.resolve(null)
          : recommendationService.getRecommendation(userId, yesterday).catch(err => {
              console.warn('Failed to load yesterday\'s recommendation:', err);
              return null;
            }),
        recoverySnapshotService.getRecoverySnapshotState(userId, yesterday).catch(() => ({ status: 'MISSING' as const })),
        fixedActivityService
          .getActivitiesInRange(userId, input.date, addDaysToLocalDateString(input.date, 1))
          .catch(err => {
            console.warn('Failed to load fixed activities for today/tomorrow:', err);
            return [];
          }),
        planBlockService
          .getBlocksInRangeState(userId, input.date, addDaysToLocalDateString(input.date, 1))
          .then(state => {
            if (state.status === 'AVAILABLE') return state.data;
            console.warn(`Failed to load authored plan blocks for today/tomorrow: ${state.status}`);
            return [];
          })
          .catch(err => {
            console.warn('Failed to load authored plan blocks for today/tomorrow:', err);
            return [];
          }),
        // ADR-0037 D-DOSE: confirmed IntentBlock progressions active on input.date, used
        // below to derive per-role duration overrides for evergreen selection. A read
        // failure here must never block today's recommendation -- it just means no
        // confirmed progression affects today's selection.
        intentBlockService.getActiveBlocksWithDiagnostics(userId, input.date, 20, addDaysToLocalDateString(input.date, WEEK_AHEAD_DAYS + 7))
          .then(state => {
            const complete = !state.truncated && state.unreadableCount === 0;
            if (!complete) console.warn('Intent-block read incomplete; development authority withheld.');
            return { blocks: state.blocks, complete };
          })
          .catch(err => {
            console.warn('Failed to load confirmed intent blocks:', err);
            return { blocks: [], complete: false };
          }),
        activityOverrideService.getAllOverrides(userId).catch(() => ({})),
        activityService.getActivitiesInRange(userId, addDaysToLocalDateString(input.date, -6), addDaysToLocalDateString(input.date, 1)).catch(() => ({ status: 'MISSING' as const })),
      ]);

      if (!isCurrent()) return;
      const activeIntentBlocks = intentBlockRead.blocks;
      const developmentIntentBlocks = intentBlockRead.complete ? activeIntentBlocks : [];
      setIntentBlocks(developmentIntentBlocks);

      const { overrides: confirmedProgressionOverrides, unsupported: unsupportedProgressionObjectives } =
        deriveDurationOverridesForDate(activeIntentBlocks, input.date);
      if (unsupportedProgressionObjectives.length > 0) {
        console.warn('Confirmed progression(s) bound to a coverage key not yet wired into selection:', unsupportedProgressionObjectives);
      }

      setYesterdayRecommendation(yesterdayRec);
      setYesterdaySnapshot(yesterdaySnapState.status === 'AVAILABLE' ? yesterdaySnapState.data : null);
      setActivityOverrides(loadedOverrides);
      if (activitiesState.status === 'AVAILABLE') {
        setRecentActivities(activitiesState.data);
      }

      setPendingAdherence(
        yesterdayRec && yesterdayRec.adherence.respondedAt === null
          ? { date: yesterday, recommendation: yesterdayRec }
          : null
      );

      const planWeekActivitiesState = await fixedActivityService.getActivitiesInRangeState(
        userId, input.date, addDaysToLocalDateString(input.date, WEEK_AHEAD_DAYS),
      );
      if (!isCurrent()) return;
      if (planWeekActivitiesState.status !== 'AVAILABLE') {
        console.warn(`Fixed activities for the plan week could not be read (${planWeekActivitiesState.status}); placement falls back to the dates the plan itself implies.`);
      }
      const planWeekActivities = planWeekActivitiesState.status === 'AVAILABLE' ? planWeekActivitiesState.data : [];

      // The outlook spans today and the next WEEK_AHEAD_DAYS dates; a plan imported to start
      // later governs its own dates there. Display-only: today's decision uses `activeExternal`.
      const [activeExternalState, outlookState] = await Promise.all([
        activeExternalPlanService.getActivePlanState(userId, input.date, planWeekActivities),
        activeExternalPlanService.getGovernedPlanDays(userId, input.date, WEEK_AHEAD_DAYS + 1, planWeekActivities),
      ]);
      if (!isCurrent()) return;
      const activeExternal = activeExternalState.status === 'AVAILABLE' ? activeExternalState.data : null;
      setActiveExternalPlan(activeExternal);
      // A failed outlook read is unknown, never "today's plan on every date".
      setExternalPlanDays(outlookState.status === 'AVAILABLE' ? outlookState.data : 'unavailable');
      if (activeExternalState.status === 'INVALID' || activeExternalState.status === 'UNAVAILABLE') {
        console.warn(`External plan could not be read (${activeExternalState.status}); today falls back to the ranked path.`);
      }

      if (isLedgerModeLoad) {
        setDecisionContextCapture(null);
        setRecommendation(null);
        setAdjustmentDirection(null);
        setActiveAlternativeId(null);
        setNextDayPlan(null);
        setHistorySnapshot(null);
        setBundleMemberStatuses([]);
        setBundleMemberInputRevision(null);
        setPendingAdherence(null);
      } else {
        const safetyStatus = getMinimumSafetyCheckinStatus(input.subjectiveCheckin);
        if (safetyStatus !== 'complete') {
          void recommendationService.saveNotApplicableContext(userId, input.date, safetyStatus);
        }
        if (canGenerateNormalRecommendation(safetyStatus)) {
        const objective = mapSnapshotToEngineInput(input.recoverySnapshot);
        const subjective = mapCheckinToSubjectiveInput(input.subjectiveCheckin);
        const context = mapContextFromGoalsAndTrainingSettings(input.activeGoals, input.trainingSettings, input.preferences, input.date, input.subjectiveCheckin, input.carriedRegionRestrictions);
        // Forecast/provisional days never receive the carry -- a current-day tissue
        // response (or its carried restriction) must not be simulated across every
        // provisional week-ahead day (issue #680's no-forecast-leakage requirement).
        const forecastContext = mapContextFromGoalsAndTrainingSettings(input.activeGoals, input.trainingSettings, input.preferences, input.date, null);
        const events = mapGoalsToUserEvents(input.activeGoals);
        const preparedSnapshot = await prepareTrainingHistorySnapshot(userId, input.date);
        if (!isCurrent()) return;
        if (!preparedSnapshot) {
          throw new Error('A revisioned training history snapshot is required for a normal recommendation.');
        }
        setHistorySnapshot(preparedSnapshot);

        // ADR-0036 (H4) D-PLACEMENT: only relevant when the active plan is v4 with an
        // intraday bundle placed today; resolveIntradayBundlePlacement returns null
        // otherwise and externalPlanContextForDate falls back to its exact pre-D-PLACEMENT
        // behavior. Ledger ceilings are derived from today's already-resolved availability
        // (no persisted occurrence-level ledger entries are wired in yet -- that broader
        // ledger-based ranking/admission unification is a separate, later H4 task).
        const scheduleWindowsState = await scheduleWindowService.getWindowsForDateState(userId, input.date);
        if (!isCurrent()) return;
        if (scheduleWindowsState.status === 'INVALID' || scheduleWindowsState.status === 'UNAVAILABLE') {
          console.warn(`Schedule windows for today could not be read (${scheduleWindowsState.status}); intraday bundle placement is withheld.`);
        }
        const todaysScheduleWindows = scheduleWindowsState.status === 'AVAILABLE' ? scheduleWindowsState.data : [];
        // H4 (#434) PR 3 step 7: real per-member started/existingBinding state, so a
        // member that has already launched keeps its window rather than being silently
        // re-resolved (D-PLACEMENT). `windowBinding` is only ever set once a caller passes
        // one into `getOrCreateExternalPlanOccurrence` -- until Phase 3 wires that for
        // non-primary members, `existingBinding` stays absent here even for a started
        // member; `started` alone is already real and meaningful today.
        let todaysExternalPlanMemberState: IntradayBundlePlacementContext['memberState'];
        try {
          // `getExternalPlanOccurrencesForDate` returns every external-plan occurrence for
          // the date regardless of plan/revision, and a v4 session's `sessionId` is
          // plan-internal, not globally unique -- `buildIntradayMemberState` requires the
          // active plan's identity so a stale or unrelated occurrence sharing a session id
          // can never silently apply its started/existingBinding to the current plan's
          // member. No active plan means no bundle to place against, so memberState stays
          // unset entirely rather than built from an identity that doesn't exist.
          const todaysExternalPlanOccurrences = activeExternal
            ? await sessionOccurrenceService.getExternalPlanOccurrencesForDate(userId, input.date)
            : [];
          if (!isCurrent()) return;
          todaysExternalPlanMemberState = activeExternal
            ? buildIntradayMemberState(todaysExternalPlanOccurrences, { planId: activeExternal.plan.planId, revision: activeExternal.plan.revision })
            : undefined;
        } catch (err) {
          // A failed read must not silently become "nothing has started" -- that would let
          // D-PLACEMENT re-resolve a member that has actually already launched. Omit
          // memberState entirely (the exact pre-wiring fallback, not a worse one).
          console.warn('Failed to read today\'s external-plan occurrence state for bundle placement:', err);
          todaysExternalPlanMemberState = undefined;
        }
        const earlyAvailability = resolveAvailability(input.date, subjective, planWeekActivities, context, input.scheduleOverlays);
        const bundleLedgerEntries: LedgerEntry[] = pendingFixedActivityLedgerEntries(
          planWeekActivities.filter(activity => activity.date === input.date),
        );
        // resolveAvailability already exposes capacity after fixed commitments. Rebuild
        // the pre-entry ceilings before feeding the same commitments to D-LEDGER, so the
        // persisted entries are consumed exactly once rather than double-counted. The
        // systemic ceiling is bounded at 1 because that is the shared ledger scale; the
        // min also preserves a zero remainder when fixed load plus overlays exhaust it.
        const pendingLedgerMinutes = bundleLedgerEntries.reduce((sum, entry) => sum + entry.reservedMinutes, 0);
        const pendingLedgerSystemicCost = bundleLedgerEntries.reduce((sum, entry) => sum + entry.reservedSystemicCost, 0);
        const bundleLedgerCeilings = {
          dailyMinuteCeiling: earlyAvailability.maxTimeMinutes + pendingLedgerMinutes,
          dailySystemicCostCeiling: Math.min(1, Math.max(0, 1 - earlyAvailability.reservedCapacityCost) + pendingLedgerSystemicCost),
        };
        const bundleLedger = computeDailyLedger(bundleLedgerCeilings, bundleLedgerEntries);
        // An unreadable fixed-activities read must not silently become "no fixed
        // commitments today": bundle placement would then be free to bind a window a
        // real (but unreadable) fixed activity actually occupies. Schedule-window state
        // follows the same fail-closed rule: only an AVAILABLE empty manifest denotes the
        // supported legacy single slot; INVALID/UNAVAILABLE data must not be reinterpreted
        // as absent metadata. Omit bundleContext entirely in either failure case.
        const bundleContext = planWeekActivitiesState.status === 'AVAILABLE' && scheduleWindowsState.status === 'AVAILABLE'
          ? {
              scheduleWindows: todaysScheduleWindows, fixedActivities: planWeekActivities, ledger: bundleLedger,
              memberState: todaysExternalPlanMemberState,
            }
          : undefined;
        const activeBundlePlan = activeExternal && isBundleCapableExternalPlan(activeExternal.plan) ? activeExternal.plan : null;
        const bundlePlacement = (activeExternal && activeBundlePlan && bundleContext)
          ? resolveIntradayBundlePlacement(activeExternal, input.date, bundleContext)
          : null;
        // Persist the placement display record and immutable D-AUDIT replay snapshot
        // best-effort; neither write may delay or fail today's recommendation.
        if (bundlePlacement) {
          void recordIntradayBundlePlacement(userId, input.date, bundlePlacement);
          const replayInputs = activeExternal && activeBundlePlan && bundleContext
            ? intradayBundlePlacementReplayInputs(activeExternal, input.date, bundleContext, bundlePlacement.bundleId)
            : null;
          if (activeExternal && activeBundlePlan && bundleContext && replayInputs) {
            void recordIntradayBundlePlacementAudit({
              userId,
              date: input.date,
              asOf: new Date().toISOString(),
              policyVersion: POLICY_VERSION,
              plan: { planId: activeBundlePlan.planId, revision: activeBundlePlan.revision, contentHash: activeExternal.header.contentHash },
              planSnapshot: activeBundlePlan,
              bundleId: bundlePlacement.bundleId,
              scheduleWindows: todaysScheduleWindows,
              fixedActivities: planWeekActivities,
              restDates: replayInputs.restDates,
              planSessions: replayInputs.planSessions,
              members: replayInputs.members,
              ledger: { ceilings: bundleLedgerCeilings, entries: bundleLedgerEntries, result: bundleLedger },
              proposal: bundlePlacement,
            }).catch(error => console.warn('Failed to persist intraday placement audit:', error));
          }
        }
        const externalContext = activeExternal ? externalPlanContextForDate(activeExternal, input.date, bundleContext) : null;
        const externalRestContext = activeExternal ? externalRestContextForDate(activeExternal, input.date) : null;

        // #872 prospective provenance: canonical performed facts are loaded once under
        // the exact coverage descriptor the live intent resolver will use, then injected
        // into the immutable prepared snapshot. This prevents the evaluator from doing a
        // hidden second read whose bytes would be absent from the persisted context.
        const performedFactsCoverageDescriptor = resolvePerformedTrainingFactsCoverageDescriptor(
          events, input.date, todayAndTomorrowPlanBlocks, input.trainingIntentProfile,
        );
        const performedTrainingFacts = await loadRequiredDashboardSource(
          'performed-training-facts',
          () => getPerformedTrainingFactsInRange(
            userId,
            addDaysToLocalDateString(input.date, -DEFAULT_OPERATIONAL_HISTORY_WINDOW_DAYS),
            input.date,
            { coverageSetDescriptor: performedFactsCoverageDescriptor },
          ),
        );
        if (!isCurrent()) return;
        const sameDayPreparedSnapshot: TrainingHistorySnapshot = {
          ...preparedSnapshot,
          performedTrainingFacts,
        };

        const mechanicalCheckinHistory = input.preferences
          && mechanicalEvidenceRequiredFor(input.trainingIntentProfile, events, input.date, todayAndTomorrowPlanBlocks, developmentIntentBlocks)
          ? await resolveMechanicalCheckinHistory(userId, input.date)
          : [];
        const evaluatedAt = new Date().toISOString();
        const { firestoreTrainingHistoryProvider } = await import('../engine/firestoreTrainingHistory');
        const historyRecorder = createTrainingHistoryReplayRecorder(firestoreTrainingHistoryProvider, {
          userId, throughDateExclusive: input.date,
        });
        const evaluatorInputs: SameDayRecommendationInputs = {
          userId,
          readiness: { subjective, objective, subjectiveBaseline: input.subjectiveBaseline },
          context,
          events,
          date: input.date,
          previousMode: yesterdayRec?.mode,
          preparedHistorySnapshot: sameDayPreparedSnapshot,
          historyProvider: historyRecorder.provider,
          fixedActivities: todayAndTomorrowFixedActivities,
          authoredPlanBlocks: todayAndTomorrowPlanBlocks,
          trainingIntentProfile: input.trainingIntentProfile,
          preferences: input.preferences,
          externalPlan: externalContext,
          externalRest: externalRestContext,
          scheduleOverlays: input.scheduleOverlays,
          confirmedProgressionOverrides,
          intentBlocks: developmentIntentBlocks,
          mechanicalCheckinHistory,
        };
        const baseRecommendation = await evaluateSameDayRecommendation(evaluatorInputs);
        const historyCapture = historyRecorder.finish();
        const trainingHistoryReplay = historyCapture
          ? { preparedSnapshot: sameDayPreparedSnapshot, capture: historyCapture } : undefined;
        if (!isCurrent()) return;
        onCapabilityMaintenanceResolved?.(userId, input.date, baseRecommendation.capabilityMaintenance ?? null);
        const recommendationWithPrescription = {
          ...baseRecommendation,
          prescription: resolveWorkoutPrescription(baseRecommendation, userId, input.date, input.preferences?.performanceProfile, baseRecommendation.executionDose, input.trainingSettings) ?? undefined
        };

        const committedRecommendation = await recommendationService.getRecommendation(userId, input.date);
        const committedReplacementId = committedRecommendation?.recommendationAudit?.authoredOccurrence?.occurrenceId;
        const committedOccurrence = committedReplacementId
          ? await sessionOccurrenceService.getOccurrence(userId, committedReplacementId)
          : null;
        const finishedReplacement = committedOccurrence?.status === 'AVAILABLE'
          && isManualOccurrence(committedOccurrence.data)
          && committedOccurrence.data.authority === 'replace_recommendation'
          && committedOccurrence.data.date === input.date
          && ['completed', 'abandoned'].includes(committedOccurrence.data.state);
        if (!isCurrent()) return;

        // M3.1/M3.4: a catalog-sourced recommendation gets its executable snapshot bound
        // and persisted (write-once, content-addressed) at composition time.
        let primarySession: Recommendation['primarySession'] = recommendationWithPrescription.primarySession;
        let externalPreparedLaunch: Recommendation['externalPreparedLaunch'];
        if (recommendationWithPrescription.prescription) {
          try {
            const launch = await prepareCatalogSessionLaunch(userId, recommendationWithPrescription.prescription);
            if (!isCurrent()) return;
            primarySession = launch.binding;
          } catch (err) {
            console.warn('Failed to prepare the catalog session binding for today\'s recommendation:', err);
          }
        } else if (
          !committedReplacementId &&
          activeExternal &&
          externalContext &&
          canLaunchExternalPlanSession(externalContext.session, {
            verdictDecision: recommendationWithPrescription.externalVerdict?.decision,
            isEvent: recommendationWithPrescription.externalPrescription?.isEvent,
            templateId: recommendationWithPrescription.template.id,
          })
        ) {
          try {
            const verdict = recommendationWithPrescription.externalVerdict;
            // #949: under `scale`, the authoring adapter freezes the exact v6
            // reducedDefinition or throws. Full and reduced forms intentionally share
            // external source identity, so retain both the requested variant and the
            // adapter-returned prescription hash as runtime launch evidence.
            const useReducedDefinition = verdict?.decision === 'scale';
            const scaleVolume = useReducedDefinition ? verdict?.executionDose?.volume : undefined;
            const launch = await prepareExternalPlanSessionLaunch(
              userId,
              {
                planId: externalContext.planId,
                revision: externalContext.revision,
                contentHash: externalContext.contentHash,
                session: externalContext.session,
              },
              { date: input.date, useReducedDefinition, scaleVolume, allowPreviouslyLaunchedOccurrence: true },
            );
            if (!isCurrent()) return;
            primarySession = launch.binding;
            externalPreparedLaunch = {
              variant: useReducedDefinition ? 'reduced' : 'full',
              prescriptionHash: launch.binding.prescriptionHash,
            };
          } catch (err) {
            console.warn('Failed to prepare the external-plan session binding for today\'s recommendation:', err);
          }
        }

        let recommendationWithSession = {
          ...recommendationWithPrescription,
          primarySession,
          ...(externalPreparedLaunch ? { externalPreparedLaunch } : {}),
        };

        // M3.3 Gated authored replacement & additional session authority (ADR-0023 / D-MAUTH)
        try {
          const replaceOccurrence = await sessionOccurrenceService.getReplaceOccurrenceForDate(userId, input.date);
          const additionalOccurrences = await sessionOccurrenceService.getAdditionalOccurrencesForDate(userId, input.date);
          const envelopeState = evaluateReadinessAndSafetyEnvelope(
            { subjective, objective, subjectiveBaseline: input.subjectiveBaseline },
            context,
            input.date,
            yesterdayRec?.mode,
          );
          const availability = resolveAvailability(
            input.date,
            subjective,
            todayAndTomorrowFixedActivities,
            context,
            input.scheduleOverlays,
          );
          let acceptedSameDaySystemicCost = baseRecommendation.template.systemicCost;
          let acceptedSameDayMinutes = baseRecommendation.template.durationMin;

          if (replaceOccurrence && isManualOccurrence(replaceOccurrence)) {
            const source = {
              kind: 'manual' as const,
              definitionId: replaceOccurrence.definitionRef.definitionId,
              revision: replaceOccurrence.definitionRef.revision,
              contentHash: replaceOccurrence.definitionRef.contentHash,
            };
            // Resolve through the content-hash boundary before freezing a new
            // occurrence-specific prescription; never bind a live definition directly.
            const defState = await resolveSessionDefinition(userId, source);
            if (defState.status === 'AVAILABLE') {
              const authoredVerdict = adjudicateAuthoredSession(
                defState.data,
                { subjective, objective, subjectiveBaseline: input.subjectiveBaseline },
                context,
                envelopeState,
                baseRecommendation.executionDose ?? { volume: 1.0, intensity: 1.0 },
                input.date,
                availability,
              );

              if (authoredVerdict.decision === 'proceed' || authoredVerdict.decision === 'scale') {
                const targetDef = authoredVerdict.scaledDefinition ?? defState.data;
                const launch = await prepareAuthoredOccurrenceLaunch(userId, source, replaceOccurrence.occurrenceId, targetDef);
                if (!isCurrent()) return;
                const traceWithoutExternalPlan = { ...(baseRecommendation.decisionTrace ?? {
                  policyVersion: '', candidateScores: [], droppedContributorObjectives: [],
                }) };
                delete traceWithoutExternalPlan.externalPlan;
                recommendationWithSession = {
                  ...baseRecommendation,
                  // The catalog prescription belongs to the displaced engine candidate,
                  // not the accepted authored occurrence.
                  prescription: undefined,
                  externalVerdict: undefined,
                  externalPrescription: undefined,
                  template: createAuthoredSessionTemplate(targetDef),
                  rationale: `${authoredVerdict.rationale} (Authored replacement for today).`,
                  mode: envelopeState.mode,
                  executionDose: authoredVerdict.executionDose ?? baseRecommendation.executionDose,
                  primarySession: launch.binding,
                  decisionTrace: {
                    ...traceWithoutExternalPlan,
                    // An authored primary is adjudicated rather than ranked against the
                    // catalog. Retaining these scores would misstate its authority.
                    candidateScores: [],
                    authoredOccurrence: {
                      occurrenceId: replaceOccurrence.occurrenceId,
                      decision: authoredVerdict.decision,
                    },
                  },
                };
                acceptedSameDaySystemicCost = authoredVerdict.acceptedSystemicCost ?? estimateAuthoredSessionSystemicCost(targetDef);
                acceptedSameDayMinutes = targetDef.duration?.min ?? acceptedSameDayMinutes;
              } else {
                recommendationWithSession = {
                  ...recommendationWithSession,
                  rationale: `${recommendationWithSession.rationale} [Notice: Scheduled replacement session was rejected by safety gates: ${authoredVerdict.rationale}]`,
                };
              }
            } else {
              recommendationWithSession = {
                ...recommendationWithSession,
                rationale: `${recommendationWithSession.rationale} [Notice: Scheduled replacement session could not be resolved (${defState.status}) and was not activated.]`,
              };
            }
          }

          const additionalBindings: SessionReferenceBinding[] = [];
          const additionalNotices: string[] = [];
          for (const occurrence of additionalOccurrences) {
            if (!isManualOccurrence(occurrence)) continue;
            const source = {
              kind: 'manual' as const,
              definitionId: occurrence.definitionRef.definitionId,
              revision: occurrence.definitionRef.revision,
              contentHash: occurrence.definitionRef.contentHash,
            };
            const defState = await resolveSessionDefinition(userId, source);
            if (defState.status !== 'AVAILABLE') {
              additionalNotices.push(`Additional session ${occurrence.occurrenceId} could not be resolved (${defState.status}).`);
              continue;
            }
            const remainingAvailability = {
              ...availability,
              maxTimeMinutes: Math.max(0, availability.maxTimeMinutes - acceptedSameDayMinutes),
            };
            const verdict = adjudicateAuthoredSession(
              defState.data,
              { subjective, objective, subjectiveBaseline: input.subjectiveBaseline },
              context,
              envelopeState,
              baseRecommendation.executionDose ?? { volume: 1.0, intensity: 1.0 },
              input.date,
              remainingAvailability,
              acceptedSameDaySystemicCost,
            );
            if (verdict.decision === 'reject') {
              additionalNotices.push(`Additional session ${occurrence.occurrenceId} was rejected by safety gates: ${verdict.rationale}`);
              continue;
            }
            const targetDef = verdict.scaledDefinition ?? defState.data;
            const launch = await prepareAuthoredOccurrenceLaunch(userId, source, occurrence.occurrenceId, targetDef);
            if (!isCurrent()) return;
            additionalBindings.push(launch.binding);
            acceptedSameDaySystemicCost += verdict.acceptedSystemicCost ?? estimateAuthoredSessionSystemicCost(targetDef);
            acceptedSameDayMinutes += targetDef.duration?.min ?? 45;
          }

          if (activeExternal && activeBundlePlan && bundlePlacement?.outcome === 'placed') {
            const ceilings: LedgerCeilings = {
              dailyMinuteCeiling: availability.maxTimeMinutes,
              dailySystemicCostCeiling: Math.max(0, 1 - availability.reservedCapacityCost),
            };
            const memberInputRevision: DashboardInputRevision = {
              availabilityRevision: `${input.date}:${availability.maxTimeMinutes}:${availability.reservedCapacityCost}`,
              completedFactsRevision: preparedSnapshot.performedTrainingFacts?.revision ?? preparedSnapshot.revision,
              checkinRevision: (input.sourceStates?.subjectiveCheckin?.status === 'AVAILABLE' && input.sourceStates.subjectiveCheckin.revision)
                ? input.sourceStates.subjectiveCheckin.revision
                : (input.subjectiveCheckin ? 'checkin-present' : 'checkin-missing'),
              placementRevision: `${activeExternal.plan.planId}:${activeExternal.plan.revision}`,
            };
            const memberResult = await adjudicateIntradayBundleMembers({
              userId,
              date: input.date,
              activePlan: activeExternal,
              bundlePlacement,
              subjective,
              objective,
              subjectiveBaseline: input.subjectiveBaseline,
              userContext: context,
              availability,
              ceilings,
              inputRevision: memberInputRevision,
              existingAdditionalBindingsCount: additionalBindings.length,
            });
            if (!isCurrent()) return;
            setBundleMemberStatuses(memberResult.statuses);
            setBundleMemberInputRevision(memberInputRevision);
            additionalBindings.push(...memberResult.bindings);
            additionalNotices.push(...memberResult.notices);
          } else {
            setBundleMemberStatuses([]);
            setBundleMemberInputRevision(null);
          }

          if (additionalBindings.length > 0 || additionalNotices.length > 0) {
            recommendationWithSession = {
              ...recommendationWithSession,
              ...(additionalBindings.length > 0 ? { additionalSessions: additionalBindings } : {}),
              rationale: additionalNotices.length > 0
                ? `${recommendationWithSession.rationale} [Notice: ${additionalNotices.join(' ')}]`
                : recommendationWithSession.rationale,
            };
          }
        } catch (occErr) {
          console.warn('Failed to evaluate authored session occurrences for today:', occErr);
        }

        let todayRec: Recommendation = {
          ...recommendationWithSession,
          recommendationAudit: buildRecommendationAudit(recommendationWithSession, sameDayPreparedSnapshot, evaluatedAt) ?? undefined,
        };
        const restoreCommittedReplacement = async (saved: DailyRecommendation): Promise<Recommendation> => {
          const binding = saved.primarySession;
          const frozen = binding ? await resolveSessionDefinition(userId, binding.sessionSource, binding.prescriptionHash) : null;
          return {
            ...todayRec,
            template: frozen?.status === 'AVAILABLE' ? createAuthoredSessionTemplate(frozen.data) : todayRec.template,
            mode: saved.mode,
            rationale: saved.rationale,
            primarySession: frozen?.status === 'AVAILABLE' ? binding : undefined,
            recommendationAudit: saved.recommendationAudit,
            executionDose: saved.recommendationAudit?.executionDose,
            externalVerdict: undefined,
            externalPrescription: undefined,
          };
        };
        if (finishedReplacement && committedRecommendation) {
          todayRec = await restoreCommittedReplacement(committedRecommendation);
          if (!isCurrent()) return;
        }
        if (committedReplacementId && !todayRec.recommendationAudit?.authoredOccurrence) {
          // A rejected/unresolved live override cannot fall through to a launch of
          // unrelated catalog/external work while its committed authority persists.
          todayRec = { ...todayRec, primarySession: undefined };
        }
        const persistRecommendation = () => recommendationService.saveRecommendation(userId, input.date, todayRec, {
          evaluatedAt,
          minimumSafetyStatus: safetyStatus,
          evaluatorInputs,
          performedTrainingFacts,
          mechanicalCheckinHistory,
          trainingHistoryReplay,
        });
        // An authored Start is exposed only after its authority/archive/lifecycle
        // hand-off commits. A failed write must not launch an uncommitted override.
        if (todayRec.recommendationAudit?.authoredOccurrence && !finishedReplacement) {
          const saved = await persistRecommendation();
          if (!isCurrent()) return;
          todayRec = saved
            ? await restoreCommittedReplacement(saved)
            : { ...todayRec, primarySession: undefined, rationale: `${todayRec.rationale} Replacement could not be saved; reload before starting.` };
          if (!isCurrent()) return;
        }
        setDecisionContextCapture({
          evaluatedAt,
          evaluatorInputs,
          trainingHistoryReplay,
          performedTrainingFacts,
        });
        setRecommendation(todayRec);

        // ADR-0037 D-DOSE: confirmedProgressionOverrides is derived for input.date only
        // (today) and deliberately not passed to tomorrow's forecast here -- a block whose
        // active window ends today must not leak into tomorrow's evaluation, and one
        // starting tomorrow was never loaded for today's date. Progression influence is
        // scoped to same-day planning until the packer has a date-scoped resolver.
        const tomorrowPlan = await loadSecondaryDashboardData(
          'next-day forecast',
          () => evaluateNextDayPlanWithIntent(
            userId, events, { subjective, objective }, forecastContext, input.date, todayRec, undefined, preparedSnapshot,
            todayAndTomorrowFixedActivities, todayAndTomorrowPlanBlocks, input.trainingIntentProfile, input.preferences,
            'max', undefined, undefined, input.scheduleOverlays, mechanicalCheckinHistory, developmentIntentBlocks,
          ),
        );
        if (!isCurrent()) return;
        setNextDayPlan(tomorrowPlan);

        if (!todayRec.recommendationAudit?.authoredOccurrence) {
          persistRecommendation()
            .then(saved => verifySessionBindingReplay(userId, saved))
            .catch(err => console.warn('Failed to persist recommendation:', err));
        }
      } else if (input.recoverySnapshot && safetyStatus !== 'complete') {
        setDecisionContextCapture(null);
        setRecommendation(createProvisionalSafetyRecommendation(safetyStatus));
        setAdjustmentDirection(null);
        setNextDayPlan(null);
        setHistorySnapshot(null);
        setBundleMemberStatuses([]);
        setBundleMemberInputRevision(null);
      } else {
        setDecisionContextCapture(null);
        setRecommendation(null);
        setNextDayPlan(null);
        setHistorySnapshot(null);
        setBundleMemberStatuses([]);
        setBundleMemberInputRevision(null);
      }
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Error loading dashboard data:', err);
      if (!hasCurrentDecisionInput) setDecisionInput(null);
      setRecommendation(null);
      setNextDayPlan(null);
      setHistorySnapshot(null);
      setDecisionContextCapture(null);
      clearExternalPlanState();
      setAdjustmentDirection(null);
      setActiveAlternativeId(null);
      const compositionRepair = resolveDecisionCompositionRepairState(err);
      if (compositionRepair) {
        setErrorRepairTargets(compositionRepair.actions);
        setError(compositionRepair.message);
      } else {
        setError('A required dashboard input could not be loaded. Retry to restore today\'s recommendation.');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [userId, clearExternalPlanState, onCapabilityMaintenanceResolved]);

  /**
   * ADR-0036 (H4) plan step 11: claim capacity atomically, then launch. The claim is the
   * gate -- not the Start button -- so a verdict that has gone stale between this dashboard
   * evaluation and the tap refuses here rather than launching on it.
   *
   * Three distinct outcomes, deliberately handled differently:
   * - `StaleDecisionError`: expected. Show the athlete-facing reason and reload, which is
   *   the only path that can write a fresh decision record. Nothing to roll back: a refused
   *   claim aborts its whole transaction.
   * - launch failure *after* a committed claim: release the claim, or the occurrence is
   *   stranded `active` with no execution and its minutes stay debited all day.
   * - success: `onStartSession` has already navigated to the runner.
   */
  const handleStartAdditionalSession = useCallback(async (
    binding: SessionReferenceBinding,
    member: IntradayBundleMemberStatus,
  ) => {
    const date = decisionInput?.date;
    if (!date || !binding.occurrenceId) return;
    setAdditionalSessionNotice(null);

    let claimed = false;
    try {
      await claimIntradayMemberLaunch({
        userId,
        date,
        occurrenceId: binding.occurrenceId,
        ...(bundleMemberInputRevision ? { dashboardInputRevision: bundleMemberInputRevision } : {}),
      });
      claimed = true;
      await onStartSession?.(binding);
    } catch (err) {
      if (err instanceof StaleDecisionError) {
        setAdditionalSessionNotice(err.athleteMessage);
        console.info(`Intraday launch refused for '${member.sessionId}':`, err.message);
        await loadDashboardData();
        return;
      }
      setAdditionalSessionNotice('Could not start this session. Nothing was launched.');
      console.error(`Failed to launch bundle member '${member.sessionId}':`, err);
      if (claimed) {
        const release = await releaseIntradayMemberClaim({ userId, date, occurrenceId: binding.occurrenceId });
        if (!release.released) {
          console.error(`Could not release the claim on ${binding.occurrenceId}: ${release.reason}`);
        }
      }
      await loadDashboardData();
    }
  }, [userId, decisionInput?.date, bundleMemberInputRevision, onStartSession, loadDashboardData]);

  const handleConfirmPredecessor = useCallback(async (
    prompt: PredecessorConfirmationPrompt,
    unexpectedFatigue: boolean,
  ) => {
    await recordPredecessorConfirmation(userId, prompt, unexpectedFatigue);
    await loadDashboardData();
  }, [userId, loadDashboardData]);

  useEffect(() => {
    loadDashboardData();
  }, [checkinComplete, loadDashboardData]);

  useAutoGarminSync({
    userId,
    decisionInput,
    onSynced: loadDashboardData,
  });

  // Phase 9.0.3: a new calendar day starts hidden again. todaysJournalEntry must be reset
  // here too, not left to DecisionJournalCard's own async read -- otherwise a non-null
  // entry from yesterday would make recommendationEffectivelyRevealed true for today until
  // the new fetch resolves, revealing today's recommendation before the athlete has had a
  // chance to record (or decline to record) today's blind verdict.
  useEffect(() => {
    setRecommendationRevealed(false);
    setTodaysJournalEntry(null);
  }, [decisionInput?.date]);

  const getDataCompleteness = () => {
    if (!decisionInput) return 0;
    const { dataQuality } = decisionInput;
    const items = [
      dataQuality.subjectiveCheckinComplete,
      dataQuality.profileReady,
    ];
    const completed = items.filter(Boolean).length;
    return Math.round((completed / items.length) * 100);
  };

  const isLedgerMode = resolvePlanningAuthorityMode(decisionInput?.preferences) === 'ledger';

  const engineInputs = useMemo(() => {
    if (isLedgerMode || !decisionInput || (!decisionInput.recoverySnapshot && !decisionInput.subjectiveCheckin)) return null;
    const subjective = mapCheckinToSubjectiveInput(decisionInput.subjectiveCheckin);
    const objective = mapSnapshotToEngineInput(decisionInput.recoverySnapshot);
    const context = mapContextFromGoalsAndTrainingSettings(decisionInput.activeGoals, decisionInput.trainingSettings, decisionInput.preferences, decisionInput.date, decisionInput.subjectiveCheckin, decisionInput.carriedRegionRestrictions);
    return { subjective, objective, context };
  }, [isLedgerMode, decisionInput]);

  const forecastEngineInputs = useMemo(() => {
    if (isLedgerMode || !decisionInput || (!decisionInput.recoverySnapshot && !decisionInput.subjectiveCheckin)) return null;
    const subjective = mapCheckinToSubjectiveInput(decisionInput.subjectiveCheckin);
    const objective = mapSnapshotToEngineInput(decisionInput.recoverySnapshot);
    // No carry here -- forecast/provisional days never receive it (issue #680's
    // no-forecast-leakage requirement, same as the today/forecast pair above).
    const context = mapContextFromGoalsAndTrainingSettings(decisionInput.activeGoals, decisionInput.trainingSettings, decisionInput.preferences, decisionInput.date, null);
    return { subjective, objective, context };
  }, [isLedgerMode, decisionInput]);

  const computeAdjustedRecommendation = useCallback((
    direction: 'easier' | 'harder' | null,
    alternativeId: string | null = null,
  ): Recommendation | null => {
    if (isLedgerMode || !recommendation) return null;
    if (!canGenerateNormalPlan) return recommendation;
    if (!engineInputs || !decisionInput) return recommendation;

    let base = recommendation;

    // Apply situational alternative if active
    if (alternativeId) {
      if (alternativeId === 'mobility') {
        // Optimization: Use O(1) Map lookup instead of O(N) array .find()
        const mobTemplate = TEMPLATES_BY_ID.get('mob_01') ?? TEMPLATES.find(t => t.modality === 'Mobility') ?? base.template;
        base = {
          ...base,
          template: mobTemplate,
          mode: 'modify',
          rationale: '1-tap alternative applied: Joint Mobility & Recovery flow.',
          prescription: undefined,
          primarySession: undefined,
        };
      } else if (alternativeId === 'recovery-walk') {
        // Optimization: Use O(1) Map lookup instead of O(N) array .find()
        const recTemplate = TEMPLATES_BY_ID.get('mob_01') ?? base.template;
        base = {
          ...base,
          template: {
            ...recTemplate,
            title: 'Active Recovery Walk',
            category: 'Mobility/Recovery',
            modality: 'Mobility',
            description: 'Low-intensity Zone 1 walk to flush muscle tissue without autonomic stress.',
          },
          mode: 'recover',
          rationale: '1-tap alternative applied: 30 min conversational recovery walk.',
          prescription: undefined,
          primarySession: undefined,
        };
      } else if (alternativeId === 'home-bodyweight') {
        // Optimization: Use O(1) Map lookup instead of O(N) array .find()
        const bwTemplate = TEMPLATES_BY_ID.get('mob_travel_flow_01') ?? TEMPLATES_BY_ID.get('mob_01') ?? base.template;
        base = {
          ...base,
          template: bwTemplate,
          mode: 'modify',
          rationale: 'No equipment available: substituted a lighter zero-equipment mobility session, not an equivalent-effort swap.',
          prescription: undefined,
          primarySession: undefined,
        };
      } else if (alternativeId.startsWith('stimulus:')) {
        const stimulusTemplateId = alternativeId.slice('stimulus:'.length);
        // Never trust an id that was merely valid when the pills rendered. A check-in,
        // injury restriction, equipment setting or time budget can change while Home stays
        // mounted, so application re-runs the same current-context matcher and fails closed.
        const matchedAlternative = applyStimulusMatchedAlternative(
          base,
          stimulusTemplateId,
          engineInputs.context,
          engineInputs.subjective.timeAvailable,
          decisionInput.date,
        );
        if (matchedAlternative) base = matchedAlternative;
      } else if (alternativeId.startsWith('time-')) {
        const targetMinutes = parseInt(alternativeId.replace('time-', ''), 10);
        if (!Number.isNaN(targetMinutes)) {
          const ratio = Math.max(0.3, Math.min(1.0, targetMinutes / (base.template.durationMin || 45)));
          base = {
            ...base,
            template: {
              ...base.template,
              durationMin: targetMinutes,
              durationMax: targetMinutes + 5,
            },
            executionDose: {
              volume: ratio,
              intensity: base.executionDose?.intensity ?? 1.0,
            },
            rationale: `${base.rationale} (Time-crunch adjusted to ${targetMinutes} min).`,
          };
        }
      }
    }

    if (!direction) {
      const resolvedPrescription = resolveWorkoutPrescription(
        base,
        userId,
        decisionInput.date,
        decisionInput.preferences?.performanceProfile,
        base.executionDose,
        decisionInput.trainingSettings,
      ) ?? undefined;
      return {
        ...base,
        prescription: resolvedPrescription ?? base.prescription,
      };
    }

    const { subjective, objective, context } = engineInputs;
    const adjusted = adjustSessionRecommendation(base, direction, { subjective, objective }, context, decisionInput.date);
    if (!adjusted) return base;
    const plannedDose = adjusted.plannedDose ?? base.plannedDose;
    const executionDose = plannedDose === undefined || !adjusted.envelopes
      ? base.executionDose
      : resolveExecutionDose(plannedDose, adjusted.envelopes.plan, direction);
    const adjustedWithExecution = { ...adjusted, plannedDose, executionDose };
    return {
      ...adjustedWithExecution,
      prescription: resolveWorkoutPrescription(adjustedWithExecution, userId, decisionInput.date, decisionInput.preferences?.performanceProfile, executionDose, decisionInput.trainingSettings) ?? undefined
    };
  }, [isLedgerMode, recommendation, canGenerateNormalPlan, engineInputs, decisionInput, userId]);

  const handleAdjustSession = useCallback((direction: 'easier' | 'harder' | null) => {
    if (isLedgerMode || !canGenerateNormalPlan) return;
    setAdjustmentDirection(direction);
    if (!recommendation || !decisionInput) return;
    const adjusted = direction ? computeAdjustedRecommendation(direction, activeAlternativeId) : null;
    recommendationService.saveRecommendation(userId, decisionInput.date, {
      ...recommendation,
      adjustment: direction ? adjusted?.adjustment : undefined,
    }, decisionContextCapture ? {
      ...decisionContextCapture,
      minimumSafetyStatus: 'complete',
      mechanicalCheckinHistory: decisionContextCapture.evaluatorInputs.mechanicalCheckinHistory,
    } : undefined)
      .then(saved => verifySessionBindingReplay(userId, saved))
      .catch(err => console.warn('Failed to persist adjusted recommendation:', err));
  }, [isLedgerMode, recommendation, canGenerateNormalPlan, decisionInput, computeAdjustedRecommendation, activeAlternativeId, userId, decisionContextCapture]);

  const handleSelectTimeCrunch = useCallback((minutes: number) => {
    const nextId = activeAlternativeId === `time-${minutes}` ? null : `time-${minutes}`;
    setActiveAlternativeId(nextId);
    if (decisionInput) {
      usabilityMetrics.recordAlternativeChosen(userId, decisionInput.date, `time_crunch_${minutes}`);
    }
  }, [activeAlternativeId, decisionInput, userId]);

  const handleSelectStimulusAlternative = useCallback((templateId: string) => {
    const nextId = activeAlternativeId === `stimulus:${templateId}` ? null : `stimulus:${templateId}`;
    setActiveAlternativeId(nextId);
    if (decisionInput) {
      usabilityMetrics.recordAlternativeChosen(userId, decisionInput.date, `stimulus_${templateId}`);
    }
  }, [activeAlternativeId, decisionInput, userId]);

  const handleSelectHomeAlternative = useCallback(() => {
    const nextId = activeAlternativeId === 'home-bodyweight' ? null : 'home-bodyweight';
    setActiveAlternativeId(nextId);
    if (decisionInput) {
      usabilityMetrics.recordAlternativeChosen(userId, decisionInput.date, 'home_bodyweight');
    }
  }, [activeAlternativeId, decisionInput, userId]);

  const handleSelectMobilityAlternative = useCallback(() => {
    const nextId = activeAlternativeId === 'mobility' ? null : 'mobility';
    setActiveAlternativeId(nextId);
    if (decisionInput) {
      usabilityMetrics.recordAlternativeChosen(userId, decisionInput.date, 'joint_mobility');
    }
  }, [activeAlternativeId, decisionInput, userId]);

  const handleSelectActiveRecoveryWalk = useCallback(() => {
    const nextId = activeAlternativeId === 'recovery-walk' ? null : 'recovery-walk';
    setActiveAlternativeId(nextId);
    if (decisionInput) {
      usabilityMetrics.recordAlternativeChosen(userId, decisionInput.date, 'recovery_walk');
    }
  }, [activeAlternativeId, decisionInput, userId]);

  const handleResetAlternative = useCallback(() => {
    setActiveAlternativeId(null);
    setAdjustmentDirection(null);
  }, []);

  // Computed off the engine's own pick (recommendation.template), never off activeRec --
  // otherwise selecting one alternative would recompute alternatives-of-an-alternative.
  const stimulusAlternatives = useMemo(() => {
    if (isLedgerMode || !recommendation || !engineInputs || !decisionInput) return [];
    return findStimulusMatchedAlternatives(
      recommendation.template,
      engineInputs.context,
      engineInputs.subjective.timeAvailable,
      decisionInput.date,
    );
  }, [isLedgerMode, recommendation, engineInputs, decisionInput]);

  // An alternative can become invalid without Home unmounting (for example after a fresh
  // check-in adds a Running restriction). Remove stale UI state as soon as the current
  // candidate set changes. computeAdjustedRecommendation independently fails closed too,
  // so there is no one-render safety window while this effect is waiting to run.
  useEffect(() => {
    if (!activeAlternativeId?.startsWith('stimulus:')) return;
    const templateId = activeAlternativeId.slice('stimulus:'.length);
    if (stimulusAlternatives.some(candidate => candidate.id === templateId)) return;
    setActiveAlternativeId(null);
    setAdjustmentDirection(null);
  }, [activeAlternativeId, stimulusAlternatives]);

  const activeRec = useMemo(
    () => computeAdjustedRecommendation(adjustmentDirection, activeAlternativeId),
    [computeAdjustedRecommendation, adjustmentDirection, activeAlternativeId]
  );

  const morningEvidence = useMemo(() => {
    if (isLedgerMode || !decisionInput) return null;
    return assembleMorningDecisionEvidence(
      decisionInput.recoverySnapshot ?? null,
      yesterdaySnapshot,
      activeRec,
      yesterdayRecommendation,
      decisionInput,
    );
  }, [isLedgerMode, decisionInput, yesterdaySnapshot, activeRec, yesterdayRecommendation]);

  const todaysEngineVerdict = !isLedgerMode && activeRec && canGenerateNormalPlan
    ? resolveEngineShadowVerdict(activeRec.mode, activeRec.externalVerdict?.decision)
    : null;
  // Phase 9.0.3's shadow-mode reveal gate/Decision Journal card is a single-athlete
  // evidence-collection tool (docs/plans/phase-9-0-shadow-mode-and-decision-journal.md),
  // not a general onboarding surface -- opt-in per account, off by default so a new user's
  // first visit shows today's recommendation immediately instead of an unfamiliar gate.
  const shadowModeEnabled = !isLedgerMode && decisionInput?.preferences?.shadowModeEnabled === true;
  const recommendationEffectivelyRevealed = !shadowModeEnabled || recommendationRevealed || !!todaysJournalEntry;

  // Ledger mode runs no engine evaluation: WeekAheadStrip's imported-plan branch never reads
  // `planningMode`, and the sidebar falls back to the plain Active Goals list.
  const eventPeriodization = useMemo(() => {
    if (isLedgerMode || !decisionInput) return null;
    const events = mapGoalsToUserEvents(decisionInput.activeGoals);
    return {
      events,
      today: evaluatePeriodizationPhase(events, decisionInput.date),
    };
  }, [isLedgerMode, decisionInput]);

  const resolvedPlanningMode = useMemo(() => {
    if (isLedgerMode || !decisionInput || !eventPeriodization) return undefined;
    return resolvePlanningContext(
      decisionInput.trainingIntentProfile,
      eventPeriodization.today,
      decisionInput.date,
    ).mode;
  }, [isLedgerMode, decisionInput, eventPeriodization]);

  const allTodayImportedSessions = useMemo(() => {
    if (!activeExternalPlan || !decisionInput?.date) return [];
    return activeExternalPlan.placed
      .filter(item => item.date === decisionInput.date && item.status !== 'dropped' && item.status !== 'superseded')
      .slice()
      .sort((a, b) => {
        const aOrder = 'intraday' in a.session && a.session.intraday ? a.session.intraday.order : Number.MAX_SAFE_INTEGER;
        const bOrder = 'intraday' in b.session && b.session.intraday ? b.session.intraday.order : Number.MAX_SAFE_INTEGER;
        return aOrder - bOrder;
      });
  }, [activeExternalPlan, decisionInput]);

  const primaryDisplayedExternalSessionId = useMemo(() => {
    if (!canGenerateNormalPlan || !recommendationEffectivelyRevealed || !activeRec?.externalPrescription) {
      return null;
    }
    return activeRec.externalPrescription.sessionId;
  }, [canGenerateNormalPlan, recommendationEffectivelyRevealed, activeRec]);

  const remainingTodayImportedSessions = useMemo(() => {
    if (allTodayImportedSessions.length === 0) return [];
    const bundleMemberIds = new Set(bundleMemberStatuses.map(m => m.sessionId));
    return allTodayImportedSessions.filter(item => {
      if (primaryDisplayedExternalSessionId && item.session.id === primaryDisplayedExternalSessionId) {
        return false;
      }
      if (bundleMemberIds.has(item.session.id)) {
        return false;
      }
      return true;
    });
  }, [allTodayImportedSessions, primaryDisplayedExternalSessionId, bundleMemberStatuses]);


  const [fixedActivitiesState, setFixedActivitiesState] = useState<DataState<FixedActivity[]>>({ status: 'AVAILABLE', data: [], revision: null });
  useEffect(() => {
    let cancelled = false;
    if (!decisionInput) {
      setFixedActivitiesState({ status: 'AVAILABLE', data: [], revision: null });
      return () => { cancelled = true; };
    }
    const endDate = addDaysToLocalDateString(decisionInput.date, WEEK_AHEAD_DAYS);
    fixedActivityService.getActivitiesInRangeState(userId, decisionInput.date, endDate)
      .then(state => { if (!cancelled) setFixedActivitiesState(state); })
      .catch(err => {
        console.warn('Failed to load fixed activities:', err);
        if (!cancelled) setFixedActivitiesState({ status: 'UNAVAILABLE', operation: 'read fixed activities', retryable: true });
      });
    return () => { cancelled = true; };
  }, [userId, decisionInput]);
  const fixedActivities = useMemo(
    () => (fixedActivitiesState.status === 'AVAILABLE' ? fixedActivitiesState.data : []),
    [fixedActivitiesState]
  );

  const [planBlocksState, setPlanBlocksState] = useState<DataState<AuthoredPlanBlock[]>>({ status: 'AVAILABLE', data: [], revision: null });
  useEffect(() => {
    let cancelled = false;
    if (!decisionInput) {
      setPlanBlocksState({ status: 'AVAILABLE', data: [], revision: null });
      return () => { cancelled = true; };
    }
    const endDate = addDaysToLocalDateString(decisionInput.date, WEEK_AHEAD_DAYS);
    planBlockService.getBlocksInRangeState(userId, decisionInput.date, endDate)
      .then(state => { if (!cancelled) setPlanBlocksState(state); })
      .catch(err => {
        console.warn('Failed to load authored plan blocks:', err);
        if (!cancelled) setPlanBlocksState({ status: 'UNAVAILABLE', operation: 'read plan blocks', retryable: true });
      });
    return () => { cancelled = true; };
  }, [userId, decisionInput]);
  const authoredPlanBlocks = useMemo(
    () => (planBlocksState.status === 'AVAILABLE' ? planBlocksState.data : []),
    [planBlocksState]
  );

  const [selectedNextDayTier, setSelectedNextDayTier] = useState<'green' | 'yellow' | 'red'>('green');
  const [weekAheadPlan, setWeekAheadPlan] = useState<WeekAheadPlan | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (isLedgerMode || !forecastEngineInputs || !decisionInput || !activeRec || !canGenerateNormalPlan || !historySnapshot) {
      setWeekAheadPlan(null);
      return () => { cancelled = true; };
    }
    if (fixedActivitiesState.status !== 'AVAILABLE' || planBlocksState.status !== 'AVAILABLE') {
      console.warn(`Skipping week-ahead plan generation: fixed activities=${fixedActivitiesState.status}, plan blocks=${planBlocksState.status}; both must be AVAILABLE.`);
      setWeekAheadPlan(null);
      return () => { cancelled = true; };
    }
    const { subjective, objective, context } = forecastEngineInputs;
    const tomorrowRec = nextDayPlan
      ? (nextDayPlan.branches[selectedNextDayTier]?.recommendation ?? nextDayPlan.branches.green.recommendation)
      : null;
    void generateWeekAheadPlanWithIntent(
      userId,
      { subjective, objective },
      context,
      decisionInput.preferences,
      eventPeriodization?.events ?? [],
      decisionInput.date,
      activeRec,
      tomorrowRec,
      // ADR-0037 D-DOSE: no progressionOverrides here -- a confirmed progression's duration
      // override is date-scoped to a single day, but week-ahead packs the whole horizon in
      // one call. Progression influence is scoped to same-day planning until the packer has
      // a date-scoped resolver (see the same-day evaluateTrainingWithIntent call above).
      { days: WEEK_AHEAD_DAYS, fixedActivities, authoredPlanBlocks, scheduleOverlays: decisionInput.scheduleOverlays, intentBlocks },
      undefined,
      historySnapshot,
      decisionInput.trainingIntentProfile,
    ).then(plan => {
      if (!cancelled) setWeekAheadPlan(plan);
    }).catch(err => {
      if (!cancelled) {
        console.warn('Failed to generate week-ahead plan:', err);
        setWeekAheadPlan(null);
      }
    });
    return () => { cancelled = true; };
  }, [isLedgerMode, userId, forecastEngineInputs, decisionInput, activeRec, canGenerateNormalPlan, nextDayPlan, selectedNextDayTier, eventPeriodization, historySnapshot, fixedActivitiesState, fixedActivities, planBlocksState, authoredPlanBlocks, intentBlocks]);

  if (loading) {
    return (
      <div className="home-container">
        <div className="loading-state">
          <p>Loading dashboard...</p>
        </div>
      </div>
    );
  }

  if (error && !decisionInput) {
    return (
      <div className="home-container">
        <div className="error-state">
          <p>{error}</p>
          {errorRepairTargets.length > 0 && (
            <p className="error-state-hint">
              {errorRepairTargets.some(target => target.kind === 'resync')
                ? 'Forcing a fresh Garmin sync below re-writes the flagged data and clears this error.'
                : 'Re-saving the flagged data below re-validates it and clears this error.'}
            </p>
          )}
          <div className="error-state-actions">
            {errorRepairTargets.map(target => target.kind === 'navigate' ? (
              <button key={target.screen} type="button" onClick={() => onNavigate(target.screen)}>
                {target.label} →
              </button>
            ) : (
              <GarminSyncNowButton key="resync" userId={userId} onSynced={loadDashboardData} />
            ))}
            <button onClick={loadDashboardData}>Retry</button>
          </div>
        </div>
      </div>
    );
  }

  const completeness = getDataCompleteness();
  const periodizationToday = eventPeriodization?.today ?? null;
  const subjectiveReadiness = decisionInput?.subjectiveCheckin?.readiness ?? null;
  const subjectiveReadinessLabel = subjectiveReadiness === null
    ? null
    : subjectiveReadiness >= 8 ? 'High' : subjectiveReadiness >= 5 ? 'Moderate' : 'Low';

  // OQ3: in ledger mode the check-in is a prompt, not a plan-generation gate -- LedgerTodayCard
  // renders its own "Check in first" prompt, so the engine gate banner is hidden.
  const isCheckinMissing = !isLedgerMode && !decisionInput?.dataQuality.hasSubjectiveCheckin;

  return (
    <div className="home-container">
      {error && (
        <div className="error-state dashboard-inline-error" role="alert">
          <p>{error}</p>
          {errorRepairTargets.length > 0 && (
            <p className="error-state-hint">
              {errorRepairTargets.some(target => target.kind === 'resync')
                ? 'Forcing a fresh Garmin sync below re-writes the flagged data and clears this error.'
                : 'Re-saving the flagged data below re-validates it and clears this error.'}
            </p>
          )}
          <div className="error-state-actions">
            {errorRepairTargets.map(target => target.kind === 'navigate' ? (
              <button key={target.screen} type="button" onClick={() => onNavigate(target.screen)}>
                {target.label} →
              </button>
            ) : (
              <GarminSyncNowButton key="resync" userId={userId} onSynced={loadDashboardData} />
            ))}
            <button onClick={loadDashboardData}>Retry</button>
          </div>
        </div>
      )}

      {hasPendingNextMorningFollowup && (
        <aside className="session-response-reminder" aria-label="Session response follow-up">
          <div>
            <strong>A next-morning follow-up is waiting.</strong>
            <span>Record how the relevant area feels this morning so today&apos;s plan uses the latest tissue response.</span>
          </div>
          <button type="button" onClick={() => onNavigate('checkin')}>Answer follow-up</button>
        </aside>
      )}

      {laterDayFollowup && (
        <LaterDayFollowupCard
          userId={userId}
          target={laterDayFollowup}
          onAnswered={handleLaterDayAnswered}
          onDismiss={dismissLaterDayFollowup}
        />
      )}

      {isCheckinMissing && (
        <section className="checkin-action-gate-card" aria-label="Morning check-in required">
          <div className="gate-content">
            <div className="gate-text">
              <h3>Good morning</h3>
              <p>Complete your morning check-in (~10 sec) to generate today's plan.</p>
            </div>
            <button
              type="button"
              className="btn-primary start-checkin-gate-btn"
              onClick={() => onNavigate('checkin')}
            >
              Start Check-in ✓
            </button>
          </div>
          {decisionInput?.recoverySnapshot && (
            <div className="gate-garmin-strip">
              <span className="strip-item">Sleep <strong>{decisionInput.recoverySnapshot.raw.sleepScore ?? '--'}</strong></span>
              <span className="strip-item">HRV <strong>{decisionInput.recoverySnapshot.raw.hrvOvernightAvg ?? '--'} ms</strong></span>
              <span className="strip-item">RHR <strong>{decisionInput.recoverySnapshot.raw.restingHr ?? '--'} bpm</strong></span>
              <span className="strip-item">Battery <strong>{decisionInput.recoverySnapshot.raw.bodyBatteryWake ?? '--'}</strong></span>
            </div>
          )}
        </section>
      )}

      <div className="home-dashboard-layout">
        <div className="home-main-col">
          <div className="home-data-confidence-row">
            <DataConfidenceIndicator confidence={decisionInput?.dataConfidence} onRefresh={loadDashboardData} />
          </div>

          {/* The first, still-unrecorded verdict is an intentional reveal gate. Once it has
              been recorded, it no longer needs premium dashboard space and moves to the
              insights disclosure below, where the editable evening outcome remains available. */}
          {shadowModeEnabled && decisionInput && !todaysJournalEntry && (
            <DecisionJournalCard
              userId={userId}
              date={decisionInput.date}
              engineVerdict={todaysEngineVerdict}
              engineRevealed={recommendationEffectivelyRevealed}
              onEntryChange={handleJournalEntryChange}
            />
          )}

          {decisionInput?.date && (
            <HealthAnomalyCard
              userId={userId}
              currentDate={decisionInput.date}
              onNavigate={onNavigate}
              liveRevision={healthAnomalyRevision}
            />
          )}

          {planChanges && decisionInput?.date && (
            <PlanNotice
              userId={userId}
              date={decisionInput.date}
              activePlan={activeExternalPlan}
              changes={planChanges}
            />
          )}

          {isLedgerMode ? (
            <LedgerTodayCard
              userId={userId}
              date={decisionInput?.date ?? ''}
              activeExternalPlan={activeExternalPlan}
              sessions={allTodayImportedSessions}
              todayCheckIn={decisionInput?.subjectiveCheckin ?? null}
              hasCoach={planChanges?.hasCoach ?? false}
              onNavigate={onNavigate}
              onStartSession={onStartSession}
            />
          ) : (
            <>
              {/* Hero Morning Decision Card with Progressive Disclosure */}
              {activeRec && morningEvidence ? (
                canGenerateNormalPlan && !recommendationEffectivelyRevealed ? (
                  <div className="dashboard-card recommendation-hidden">
                    <p className="card-empty">Today's recommendation is ready.</p>
                    <button type="button" className="reveal-recommendation-btn" onClick={handleRevealRecommendation}>
                      👁️ Reveal today's recommendation
                    </button>
                    <p className="reveal-hint">
                      Recording your own plan's verdict first is what the Decision Journal card above measures.
                    </p>
                  </div>
                ) : (
                  <MorningDecisionCard
                    userId={userId}
                    date={decisionInput?.date ?? ''}
                    recommendation={activeRec}
                    evidence={morningEvidence}
                    prescription={activeRec?.prescription}
                    adjustmentDirection={adjustmentDirection}
                    activeAlternativeId={activeAlternativeId}
                    isGateLocked={recommendation?.envelopes?.safety.clinicalFlagActive ?? false}
                    gateLockedReason={recommendation?.envelopes?.safety.clinicalFlagActive ? 'Harder option is disabled because an active pain or injury flag restricts physical loading.' : undefined}
                    onAdjustLoad={handleAdjustSession}
                    onSelectTimeCrunch={handleSelectTimeCrunch}
                    stimulusAlternatives={stimulusAlternatives}
                    onSelectStimulusAlternative={handleSelectStimulusAlternative}
                    onSelectHomeAlternative={handleSelectHomeAlternative}
                    onSelectMobilityAlternative={handleSelectMobilityAlternative}
                    onSelectActiveRecoveryWalk={handleSelectActiveRecoveryWalk}
                    onResetAlternative={handleResetAlternative}
                    onStartSession={onStartSession}
                    onOpenReclassify={recentActivities.length > 0 ? () => setReclassifyModalOpen(true) : undefined}
                  />
                )
              ) : (
                <div className="dashboard-card empty-recommendation-card">
                  <p className="card-empty">
                    {!decisionInput?.dataQuality.hasSubjectiveCheckin
                      ? "Complete your morning check-in to generate today's recommendation."
                      : decisionInput.subjectiveCheckin && !decisionInput.dataQuality.subjectiveCheckinComplete
                      ? "Today's check-in is only partially filled in — finish it to get a recommendation."
                      : 'Unable to compute a recommendation yet.'}
                  </p>
                </div>
              )}

              {bundleMemberStatuses.length > 0 && (
                <>
                  {additionalSessionNotice && (
                    <p className="additional-session-notice" role="status">{additionalSessionNotice}</p>
                  )}
                  <AdditionalSessionsCard
                    members={bundleMemberStatuses}
                    onStartMember={handleStartAdditionalSession}
                    onConfirmPredecessor={handleConfirmPredecessor}
                  />
                </>
              )}

              {activeExternalPlan && decisionInput && remainingTodayImportedSessions.length > 0 && (
                <TodayImportedSessionsCard
                  userId={userId}
                  date={decisionInput.date}
                  planId={activeExternalPlan.plan.planId}
                  revision={activeExternalPlan.plan.revision}
                  planTitle={activeExternalPlan.plan.title}
                  contentHash={activeExternalPlan.header.contentHash}
                  sessions={remainingTodayImportedSessions}
                  allTodaySessions={allTodayImportedSessions}
                  primaryDisplayedSessionId={primaryDisplayedExternalSessionId}
                  clinicalEscalationRequired={recommendation?.envelopes?.safety.clinicalEscalationRequired === true}
                  verdictsBySessionId={
                    recommendationEffectivelyRevealed && !adjustmentDirection && !activeAlternativeId &&
                    activeRec?.externalVerdict && activeRec.externalPrescription &&
                    activeRec.externalPrescription.planId === activeExternalPlan.plan.planId &&
                    activeRec.externalPrescription.revision === activeExternalPlan.plan.revision
                      ? { [activeRec.externalPrescription.sessionId]: activeRec.externalVerdict.decision }
                      : undefined
                  }
                  onStartSession={canGenerateNormalPlan ? onStartSession : undefined}
                />
              )}

              {!canGenerateNormalPlan && (
                <MinimumSafetyCheckin
                  userId={userId}
                  existingCheckin={decisionInput?.subjectiveCheckin ?? null}
                  onCompleted={loadDashboardData}
                />
              )}
            </>
          )}

          {activityOverrides && reclassifyModalOpen && recentActivities.length > 0 && (
            <ActivityReclassificationModal
              userId={userId}
              activities={recentActivities}
              existingOverrides={activityOverrides}
              isOpen={reclassifyModalOpen}
              onClose={() => setReclassifyModalOpen(false)}
              onSaved={loadDashboardData}
            />
          )}

          {/* Ledger mode with no imported plan has nothing to outlook; LedgerTodayCard
              already carries the import prompt, so the empty section is hidden. */}
          {(!isLedgerMode || activeExternalPlan || externalPlanDays === 'unavailable'
            || (Array.isArray(externalPlanDays) && externalPlanDays.some(day => day.active))) && (
            <div className="home-week-strip-section">
              <div className="section-header-row">
                <h4>7-Day Outlook</h4>
                <button
                  type="button"
                  className="view-plan-link-btn"
                  onClick={() => onNavigate('plan')}
                >
                  View full plan →
                </button>
              </div>
              <WeekAheadStrip
                plan={weekAheadPlan}
                nextDayPlan={nextDayPlan}
                selectedTier={selectedNextDayTier}
                onSelectTier={setSelectedNextDayTier}
                trainingIntentProfile={decisionInput?.trainingIntentProfile}
                scheduleOverlays={decisionInput?.scheduleOverlays}
                planningMode={resolvedPlanningMode}
                externalPlan={activeExternalPlan}
                externalPlanDays={externalPlanDays}
                today={decisionInput?.date}
                userId={userId}
                planningAuthorityMode={isLedgerMode ? 'ledger' : 'engine'}
                clinicalEscalationRequired={
                  isLedgerMode
                    ? hasRecordedRedFlag(decisionInput?.subjectiveCheckin)
                    : recommendation?.envelopes?.safety.clinicalEscalationRequired === true
                }
              />
            </div>
          )}
        </div>

        <div className="home-sidebar-col">
          <div className="sidebar-status-cards">
            <div className="dashboard-card recovery-card">
              <div className="card-header">
                <h3>Today's Recovery</h3>
                {decisionInput?.recoverySnapshot ? (
                  <span className="status-badge status-normal">
                    Sleep {decisionInput.recoverySnapshot.raw.sleepScore ?? '--'} · HRV {decisionInput.recoverySnapshot.raw.hrvOvernightAvg ?? '--'}ms
                  </span>
                ) : (
                  <span className="status-badge status-neutral">Wearable Optional</span>
                )}
              </div>

              {decisionInput?.recoverySnapshot ? (
                <div className="recovery-metrics revealed">
                  <div className="metric">
                    <span className="metric-label">Sleep Score</span>
                    <span className="metric-value">
                      {decisionInput.recoverySnapshot.raw.sleepScore ?? '--'}
                    </span>
                  </div>
                  <div className="metric">
                    <span className="metric-label">Resting HR</span>
                    <span className="metric-value">
                      {decisionInput.recoverySnapshot.raw.restingHr ?? '--'}
                    </span>
                  </div>
                  <div className="metric">
                    <span className="metric-label">HRV</span>
                    <span className="metric-value">
                      {decisionInput.recoverySnapshot.raw.hrvOvernightAvg ?? '--'}
                    </span>
                  </div>
                  <div className="metric">
                    <span className="metric-label">Body Battery</span>
                    <span className="metric-value">
                      {decisionInput.recoverySnapshot.raw.bodyBatteryWake ?? '--'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="card-empty">No wearable synced. Training readiness is guided by your daily check-in.</p>
              )}
            </div>
          </div>

          <details className="home-insights-disclosure">
            <summary className="home-insights-summary">More insights & history ›</summary>
            <div className="home-insights-content">
          {shadowModeEnabled && decisionInput && todaysJournalEntry && (
            <DecisionJournalCard
              userId={userId}
              date={decisionInput.date}
              engineVerdict={todaysEngineVerdict}
              engineRevealed={recommendationEffectivelyRevealed}
              onEntryChange={handleJournalEntryChange}
            />
          )}
          {completeness < 100 && (
            <div className="completeness-card dashboard-card">
              <div className="completeness-header">
                <span>Profile Completeness</span>
                <span>{completeness}%</span>
              </div>
              <div className="completeness-bar">
                <div
                  className="completeness-fill"
                  style={{ width: `${completeness}%` }}
                />
              </div>
            </div>
          )}

          {pendingAdherence && (
            <AdherencePrompt
              userId={userId}
              date={pendingAdherence.date}
              recommendation={pendingAdherence.recommendation}
              onResolved={handlePendingAdherenceResolved}
            />
          )}

          <div className="sidebar-status-cards">

            <div className="dashboard-card" onClick={() => onNavigate('checkin')}>
              <div className="card-header">
                <h3>Today's Check-in</h3>
                {isLedgerMode ? (
                  decisionInput?.subjectiveCheckin ? (
                    <span className="status-badge success">Recorded ✓</span>
                  ) : (
                    <span className="status-badge status-neutral">Optional</span>
                  )
                ) : canGenerateNormalPlan ? (
                  <span className="status-badge success">Complete ✓</span>
                ) : (
                  <span className="status-badge pending">Safety check needed</span>
                )}
              </div>

              {decisionInput?.subjectiveCheckin ? (
                <div className="checkin-summary">
                  <div className="readiness-score">
                    <span className="score-label">Subjective Readiness</span>
                    <span className="score-value">{subjectiveReadiness ?? '--'}{subjectiveReadiness !== null && <small>/10</small>}</span>
                    {subjectiveReadinessLabel && <span className="readiness-label">{subjectiveReadinessLabel}</span>}
                  </div>
                  <p className="card-action">Edit check-in</p>
                </div>
              ) : (
                <div className="card-empty">
                  <p>No check-in today</p>
                  <p className="card-action">Start check-in</p>
                </div>
              )}
            </div>

            <div className="dashboard-card" onClick={() => onNavigate('goals')}>
              <div className="card-header">
                <h3>{periodizationToday?.focusEvent ? 'Focus Event' : 'Active Goals'}</h3>
              </div>

              {periodizationToday?.focusEvent ? (
                <div className="goals-preview event-preview">
                  <strong className="event-title">{periodizationToday.focusEvent.title}</strong>
                  <span className="event-meta">
                    {formatEventTiming(periodizationToday.daysToEvent)} · {periodizationToday.phase.phaseName} phase
                  </span>
                  <button type="button" className="card-action" onClick={(e) => { e.stopPropagation(); onNavigate('goals'); }}>Manage goals →</button>
                </div>
              ) : decisionInput?.activeGoals.length ? (
                <div className="goals-preview">
                  {['short-term', 'mid-term', 'long-term'].map(category => {
                    const goal = decisionInput.activeGoals.find(g => g.category === category);
                    return goal ? (
                      <div key={category} className="goal-item">
                        <span className="goal-category">{category}</span>
                        <span className="goal-title">
                          {goal.title}
                          {goal.eventCategory && goal.targetDate && (
                            <span className="goal-event-days"> · 🏁 {(() => {
                              const days = getDaysToEvent(goal.targetDate, decisionInput.date);
                              return days >= 0 ? `in ${days}d` : `${Math.abs(days)}d ago`;
                            })()}</span>
                          )}
                        </span>
                      </div>
                    ) : null;
                  })}
                  <p className="card-action">Tap to manage</p>
                </div>
              ) : (
                <div className="card-empty">
                  <p>No active goals</p>
                  <p className="card-action">Tap to add</p>
                </div>
              )}
            </div>

            {periodizationToday?.staleEvents.length ? (
              <div className="dashboard-card stale-event-card">
                <div className="card-header"><h3>Past Events</h3></div>
                <p>Update the outcome for these events:</p>
                <ul>
                  {periodizationToday.staleEvents.map(event => <li key={event.id}>{event.title}</li>)}
                </ul>
                <button type="button" className="card-action" onClick={() => onNavigate('goals')}>Review goals and events</button>
              </div>
            ) : null}

            <div className="dashboard-card" onClick={() => onNavigate('constraints')}>
              <div className="card-header">
                <h3>Training Status</h3>
              </div>

              {activeGuardrails.length > 0 ? (
                <div className="constraints-preview">
                  {activeGuardrails.slice(0, 3).map(setting => (
                    <div key={setting.label} className="constraint-item">
                      <span className="constraint-name">{setting.label}</span>
                      <span className={`constraint-severity ${setting.kind}`}>
                        {setting.kind === 'guardrail' ? 'required' : 'available'}
                      </span>
                    </div>
                  ))}
                  {activeGuardrails.length > 3 && (
                    <p className="more-items">
                      +{activeGuardrails.length - 3} more
                    </p>
                  )}
                  <p className="card-action">Tap to manage</p>
                </div>
              ) : (
                <div className="card-empty">
                  <p>No active restrictions</p>
                  <p className="card-action">View training setup</p>
                </div>
              )}
            </div>

            {/* ADR-0037 H5c: a thin, static entry point only -- checking for due reviews
                here would add another async fetch to Home's own dashboard load, and this
                feature deliberately has no recommendation-time read (see the H5c design
                doc's "no recommendation-time query" invariant). The live due-block list
                lives in ProgressionReviewPanel itself, inside Training Setup. */}
            <div className="dashboard-card" onClick={() => onNavigate('constraints')}>
              <div className="card-header">
                <h3>Progression Review</h3>
              </div>
              <div className="card-empty">
                <p>Author or review a bounded progression target</p>
                <p className="card-action">Open Training Setup</p>
              </div>
            </div>

            {onViewData && (
              <button onClick={onViewData} className="quick-action-btn secondary full-width">
                📊 View Data
              </button>
            )}
          </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
