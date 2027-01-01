import type { PlacementReason } from '../ledger/models';
import { withPlacementReason } from './placementReason';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  activeExternalPlanService,
  externalRestContextForDate,
  governedPlacedSessions,
  governedRestDates,
  governingPlanTitles,
  type ActiveExternalPlan,
  type GovernedPlanDay,
} from '../services/activeExternalPlanService';
import { PlacementChangedError } from '../planShift/errors';
import { externalPlanService } from '../services/externalPlanService';
import { fixedActivityService } from '../services/fixedActivityService';
import { planBlockService } from '../services/planBlockService';
import { garminConnectionService } from '../services/garminConnectionService';
import { decisionComposer } from '../engine/composer';
import {
  applyConfirmedProposal,
  occupiesDate,
  proposeReplacement,
  type ReplacementProposal,
} from '../engine/externalPlacement';
import { critiqueExternalWeek, type ExternalWeekCritique } from '../engine/externalCritique';
import { resolveTrainingIntent, prepareTrainingHistorySnapshot } from '../engine/trainingIntent';
import { computeInternalResponseStrain } from '../engine/fatigue';
import { generateWeekAheadPlanWithIntent, trailingHistoryFromCompletedExposures, type WeekAheadPlan } from '../engine/planner';
import { mapSnapshotToEngineInput, mapCheckinToSubjectiveInput, mapGoalsToUserEvents, mapContextFromGoalsAndTrainingSettings } from '../engine/adapters';
import { evaluateTrainingWithIntent, evaluateNextDayPlanWithIntent } from '../engine/rules';
import { evaluatePeriodizationPhase } from '../engine/periodization';
import { resolvePlanningContext } from '../engine/planningMode';
import {
  canGenerateNormalRecommendation,
  getMinimumSafetyCheckinStatus,
} from '../engine/safetyCheckin';
import { addDaysToLocalDateString, getLocalDateString } from '../utils/localDate';
import type {
  ExternalPlacementAssignment,
  ExternalPlanPlacement,
  FixedActivity,
  DailyDecisionInput,
  NextDayPotentialPlan,
  Recommendation,
} from '../engine/models';
import type { Screen } from '../types/navigation';
import { SCREEN_LABELS } from '../types/navigation';
import { ExternalPlanWeek } from './ExternalPlanWeek';
import { ExternalPlanImport } from './ExternalPlanImport';
import { WeekAheadStrip } from './WeekAheadStrip';
import { GarminSyncNowButton } from './GarminSyncNowButton';
import {
  resolveDecisionCompositionRepairState,
  resolveDecisionSourceRepairState,
  type ErrorRepairAction,
} from './errorRepairAction';
import {
  resolveWearablePlanningMode,
  type WearablePlanningMode,
} from '../utils/wearablePlanningGate';
import { ScheduleOverlayCard } from './schedule/ScheduleOverlayCard';
import { ScheduleWindowsCard } from './schedule/ScheduleWindowsCard';
import { PlanAuthorityBanner } from './PlanAuthorityBanner';
import { PlacementOverlayRecoveryCard } from './PlacementOverlayRecoveryCard';
import type { AuthorityBannerInput } from './planAuthorityBannerRule';
import { RecoveryAction } from './RecoveryAction';
import './PlanView.css';
import type { CapabilityMaintenanceResult } from '../engine/capabilityMaintenance';
import {
  resolvePlanningAuthorityMode,
  type PlanningAuthorityMode,
} from '../ledger/planningAuthorityMode';
import { hasRecordedRedFlag } from '../ledger/redFlagPause';

interface PlanViewProps {
  userId: string;
  onNavigate?: (screen: Screen) => void;
  onPlanChanged?: () => void;
  onCapabilityMaintenanceResolved?: (userId: string, date: string, result: CapabilityMaintenanceResult | null) => void;
  planningAuthorityMode?: PlanningAuthorityMode;
}

const WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** The imported-plan week shown here: today and the following six days. */
const PLAN_WEEK_DAYS = 7;

function formatWeekRange(startDateStr: string): string {
  const start = new Date(`${startDateStr}T00:00:00Z`);
  const end = new Date(`${addDaysToLocalDateString(startDateStr, 6)}T00:00:00Z`);
  return `${WEEKDAY_FORMATTER.format(start)} – ${WEEKDAY_FORMATTER.format(end)}`;
}

function formatSourceList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}

export const PlanView: React.FC<PlanViewProps> = ({ userId, onNavigate, onPlanChanged, onCapabilityMaintenanceResolved, planningAuthorityMode }) => {
  const today = useMemo(() => getLocalDateString(), []);
  const [activePlan, setActivePlan] = useState<ActiveExternalPlan | null>(null);
  // The displayed week resolved per date: a plan imported to start later owns its own dates
  // even while `activePlan` (today's governing plan) is the outgoing one.
  const [governedWeek, setGovernedWeek] = useState<GovernedPlanDay[]>([]);
  const [critique, setCritique] = useState<ExternalWeekCritique | null>(null);
  const [fixedActivities, setFixedActivities] = useState<FixedActivity[]>([]);
  const [decisionInput, setDecisionInput] = useState<DailyDecisionInput | null>(null);
  const [adaptiveTodayRecommendation, setAdaptiveTodayRecommendation] = useState<Recommendation | null>(null);
  const [weekAheadPlan, setWeekAheadPlan] = useState<WeekAheadPlan | null>(null);
  const [nextDayPlan, setNextDayPlan] = useState<NextDayPotentialPlan | null>(null);
  const [selectedNextDayTier, setSelectedNextDayTier] = useState<'green' | 'yellow' | 'red'>('green');
  const [viewMode, setViewMode] = useState<'imported' | 'ai_forecast'>('imported');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [forecastUnavailable, setForecastUnavailable] = useState<string | null>(null);
  const [forecastRepairTargets, setForecastRepairTargets] = useState<ErrorRepairAction[]>([]);
  // An INVALID active coach plan cannot be reviewed in place: ExternalPlanImport starts with
  // a blank import surface. Offer replacement with a corrected revision rather than claiming
  // that the malformed stored plan itself will be opened for editing.
  const [planImportRepairOffered, setPlanImportRepairOffered] = useState<boolean>(false);
  const [unreadablePlanId, setUnreadablePlanId] = useState<string | null>(null);
  const [wearableForecastBlock, setWearableForecastBlock] = useState<{
    message: string;
    canResync: boolean;
    repairAction?: ErrorRepairAction;
  } | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [showImport, setShowImport] = useState<boolean>(false);
  // SEP-C4: the imported-plan weekly view must fail closed the same way MorningDecisionCard
  // does -- suppress workout-step detail, export, and reschedule controls while active.
  const [clinicalEscalationRequired, setClinicalEscalationRequired] = useState<boolean>(false);

  const loadPlanData = useCallback(async () => {
    // Clear stale state on every reload attempt
    setLoading(true);
    setLoadError(null);
    setForecastUnavailable(null);
    setForecastRepairTargets([]);
    setPlanImportRepairOffered(false);
    setWearableForecastBlock(null);
    setAdaptiveTodayRecommendation(null);
    setWeekAheadPlan(null);
    setNextDayPlan(null);
    setCritique(null);
    setClinicalEscalationRequired(false);

    try {
      const weekEnd = addDaysToLocalDateString(today, PLAN_WEEK_DAYS - 1);
      const [actState, blocksState, input] = await Promise.all([
        fixedActivityService.getActivitiesInRangeState(userId, today, weekEnd),
        planBlockService.getBlocksInRangeState(userId, today, weekEnd),
        decisionComposer.composeDailyDecisionInput(userId, today),
      ]);

      setDecisionInput(input);
      const modeForLoad = planningAuthorityMode ?? resolvePlanningAuthorityMode(input.preferences);
      // Ledger mode places imported sessions from fixed activities and the active plan only;
      // authored plan blocks, goals and training settings feed the engine forecast alone.
      const blocksRequired = modeForLoad === 'engine';

      // P0: Enforce strict DataState semantics. Do NOT silently convert unavailable/invalid
      // schedule data into empty arrays. These inputs have no owning repair screen, so the
      // copy names each failing status precisely and Retry remains the only local action.
      if (actState.status !== 'AVAILABLE' || (blocksRequired && blocksState.status !== 'AVAILABLE')) {
        const invalidInputs: string[] = [];
        const unavailableInputs: string[] = [];
        if (actState.status === 'INVALID') invalidInputs.push('fixed activities');
        if (blocksRequired && blocksState.status === 'INVALID') invalidInputs.push('plan blocks');
        if (actState.status === 'UNAVAILABLE') unavailableInputs.push('fixed activities');
        if (blocksRequired && blocksState.status === 'UNAVAILABLE') unavailableInputs.push('plan blocks');

        const statusParts: string[] = [];
        if (invalidInputs.length > 0) {
          statusParts.push(`${formatSourceList(invalidInputs)} ${invalidInputs.length === 1 ? 'is' : 'are'} invalid`);
        }
        if (unavailableInputs.length > 0) {
          statusParts.push(`${formatSourceList(unavailableInputs)} ${unavailableInputs.length === 1 ? 'is' : 'are'} temporarily unavailable`);
        }
        setForecastUnavailable(
          `The plan week cannot be verified because ${statusParts.join('; ')}. Retry after the invalid schedule data is corrected or the unavailable source recovers.`,
        );
        setFixedActivities([]);
        setActivePlan(null);
        setGovernedWeek([]);
        return;
      }

      const decisionSourceFailure = modeForLoad === 'engine' ? resolveDecisionSourceRepairState(input.sourceStates) : null;
      if (decisionSourceFailure) {
        setForecastRepairTargets(decisionSourceFailure.actions);
        setForecastUnavailable(decisionSourceFailure.message);
        return;
      }

      let wearableMode: WearablePlanningMode = 'wearable';
      if (modeForLoad === 'engine') {
        const recoveryState = input.sourceStates?.recoverySnapshot;
        if (recoveryState && recoveryState.status !== 'AVAILABLE' && recoveryState.status !== 'MISSING') {
          if (recoveryState.status === 'INVALID') {
            // A malformed stored snapshot is fixed by re-ingesting, not by re-reading it --
            // offer a forced resync instead of a dead-end Retry.
            setForecastRepairTargets([{ kind: 'resync' }]);
          }
          setForecastUnavailable(
            recoveryState.status === 'UNAVAILABLE'
              ? 'Recovery data is temporarily unavailable. Please retry before generating a plan.'
              : 'Recovery data needs repair before generating a plan.',
          );
          return;
        }

        if (!input.recoverySnapshot) {
          const connection = await garminConnectionService.getConnectionState(userId);
          wearableMode = resolveWearablePlanningMode(false, connection.state);
          if (wearableMode === 'sync_required') {
            setWearableForecastBlock({
              message: 'Garmin is connected, but today\'s recovery data is missing. Sync before generating a forecast.',
              canResync: true,
            });
          }
          // 'unavailable' means the reconciliation call itself failed rather than
          // confirming a real disconnect -- most often on an account with no Garmin mirror
          // doc at all (every non-Garmin user, every load). Blocking the forecast here made
          // a transient backend hiccup fully dead-end the athletes least likely to know
          // what "Garmin connection" means. Fail open into the same subjective-only
          // computation below, same as Home.tsx's dashboard load.
        }
      }

      const acts = actState.data;
      const blocks = blocksState.status === 'AVAILABLE' ? blocksState.data : [];
      setFixedActivities(acts);

      // P0: Fail closed on activeExternalPlanState errors. INVALID or UNAVAILABLE must never
      // silently decay to MISSING / no plan, as that could discard athlete placements.
      // #1172: an unreadable placement overlay alone degrades to the plan's own dates with an
      // explicit flag, so the athlete can see the warning and repair it here.
      const weekState = await activeExternalPlanService.getGovernedPlanDays(
        userId, today, PLAN_WEEK_DAYS, acts, { degradeInvalidPlacement: true },
      );
      if (weekState.status === 'INVALID' || weekState.status === 'UNAVAILABLE') {
        if (weekState.status === 'INVALID') {
          setPlanImportRepairOffered(true);
          const path = weekState.issues[0]?.documentPath.split('/') ?? [];
          setUnreadablePlanId(path[2] === 'external_plans' && path[3] ? path[3] : null);
        }
        setForecastUnavailable(
          weekState.status === 'UNAVAILABLE'
            ? 'Your active coach plan is temporarily unavailable. Check your connection and retry.'
            : 'Your active coach plan is invalid. Import a corrected plan revision, then retry.',
        );
        setFixedActivities([]);
        setActivePlan(null);
        setGovernedWeek([]);
        return;
      }

      const week = weekState.status === 'AVAILABLE' ? weekState.data : [];
      const currentPlan = week[0]?.active ?? null;
      setActivePlan(currentPlan);
      setGovernedWeek(week);

      if (modeForLoad === 'ledger') {
        // ADR-0052 OQ2: a recorded red flag pauses launch in ledger mode; the plan week hides
        // steps, export and reschedule controls for the same condition.
        setClinicalEscalationRequired(hasRecordedRedFlag(input.subjectiveCheckin));
      }

      if (modeForLoad === 'engine') {
        // P0/P1: Verify minimum safety check-in status before generating normal adaptive forecast
        const safetyStatus = getMinimumSafetyCheckinStatus(input.subjectiveCheckin);
        const canGenerateNormalPlan = canGenerateNormalRecommendation(safetyStatus);

        if (canGenerateNormalPlan && (wearableMode === 'wearable' || wearableMode === 'subjective_only' || wearableMode === 'unavailable')) {
        const subjective = mapCheckinToSubjectiveInput(input.subjectiveCheckin);
        const objective = mapSnapshotToEngineInput(input.recoverySnapshot);
        const events = mapGoalsToUserEvents(input.activeGoals);
        const context = mapContextFromGoalsAndTrainingSettings(
          input.activeGoals,
          input.trainingSettings,
          input.preferences,
          today,
          input.subjectiveCheckin,
          input.carriedRegionRestrictions,
        );
        // Forecast/provisional days never receive the carry (issue #680's
        // no-forecast-leakage requirement).
        const forecastContext = mapContextFromGoalsAndTrainingSettings(
          input.activeGoals,
          input.trainingSettings,
          input.preferences,
          today,
          null,
        );
        const preparedSnapshot = await prepareTrainingHistorySnapshot(userId, today);

        // The coach-week critique would judge a placement that is not known; withhold it.
        if (currentPlan && !currentPlan.placementOverlayInvalid) {
          const intent = await resolveTrainingIntent(
            userId,
            events,
            today,
            { subjective, objective },
            7,
            undefined,
            preparedSnapshot ?? undefined,
            blocks,
            input.trainingIntentProfile,
          );

          setCritique(
            critiqueExternalWeek({
              weekStartDate: today,
              planId: currentPlan.plan.planId,
              revision: currentPlan.plan.revision,
              placed: currentPlan.placed,
              microcycle: intent.microcycle,
              fatigue: intent.fatigue,
              internalStrain: computeInternalResponseStrain({ subjective, objective }),
              internalStrainAsOf: today,
              weeklyCommitment: intent.planningContext.profile.weeklyCommitment,
              trailingHistory: trailingHistoryFromCompletedExposures(intent.history, today),
              fixedActivities: acts,
            }),
          );
        } else {
          setCritique(null);
        }

        // Generate the 7-day AI forecast. `WeekAheadPlan.days` intentionally starts at
        // tomorrow (WeekAheadStrip labels index 0 as Tomorrow), so preserve today's ranked
        // recommendation separately for the #487 same-day authority comparison.
        if (preparedSnapshot) {
          const baseRec = await evaluateTrainingWithIntent(
            userId,
            { subjective, objective, subjectiveBaseline: input.subjectiveBaseline },
            context,
            events,
            today,
            undefined,
            undefined,
            preparedSnapshot,
            acts,
            blocks,
            input.trainingIntentProfile,
            input.preferences,
            'max',
            null,
            undefined,
            undefined,
            null,
            false,
            input.scheduleOverlays,
          );
          setAdaptiveTodayRecommendation(baseRec);
          onCapabilityMaintenanceResolved?.(userId, today, baseRec.capabilityMaintenance ?? null);
          setClinicalEscalationRequired(baseRec.envelopes?.safety.clinicalEscalationRequired === true);

          const tomorrowPlan = await evaluateNextDayPlanWithIntent(
            userId,
            events,
            { subjective, objective },
            forecastContext,
            today,
            baseRec,
            undefined,
            preparedSnapshot,
            acts,
            blocks,
            input.trainingIntentProfile,
            input.preferences,
            'max',
            undefined,
            undefined,
            input.scheduleOverlays,
          );
          setNextDayPlan(tomorrowPlan);

          const tomorrowRec =
            tomorrowPlan?.branches[selectedNextDayTier]?.recommendation ??
            tomorrowPlan?.branches.green.recommendation ??
            null;

          const forecast = await generateWeekAheadPlanWithIntent(
            userId,
            { subjective, objective },
            forecastContext,
            input.preferences,
            events,
            today,
            baseRec,
            tomorrowRec,
            { days: 7, fixedActivities: acts, authoredPlanBlocks: blocks, scheduleOverlays: input.scheduleOverlays },
            undefined,
            preparedSnapshot,
            input.trainingIntentProfile,
          );
          setWeekAheadPlan(forecast);
        }
      }
    }
    } catch (err) {
      console.error('Failed to load plan or forecast in PlanView:', err);
      const compositionRepair = resolveDecisionCompositionRepairState(err);
      if (compositionRepair) {
        // Schedule overlays are repaired by ScheduleOverlayCard on this screen; navigating
        // to Plan again would be a no-op, so keep the named message and Retry while exposing
        // cross-screen repair actions (for example Training Setup) normally.
        setForecastRepairTargets(compositionRepair.actions.filter(
          action => action.kind !== 'navigate' || action.screen !== 'plan',
        ));
        setForecastUnavailable(compositionRepair.message);
      } else {
        setLoadError('An unexpected error occurred while generating the plan. Please retry.');
      }
    } finally {
      setLoading(false);
    }
  }, [userId, today, selectedNextDayTier, onCapabilityMaintenanceResolved, planningAuthorityMode]);

  useEffect(() => {
    loadPlanData();
  }, [loadPlanData]);

  const weekHasPlan = governedWeek.some(day => day.active !== null);
  const weekPlanTitle = useMemo(() => governingPlanTitles(governedWeek).join(' → '), [governedWeek]);
  const weekPlacedSessions = useMemo(() => governedPlacedSessions(governedWeek), [governedWeek]);
  const weekRestDates = useMemo(() => governedRestDates(governedWeek), [governedWeek]);
  // Today's plan cannot move a session onto a date another plan or revision governs: the
  // resolver would never show it there.
  const datesOutsideActivePlan = useMemo(() => governedWeek
    .filter(day => day.active?.plan.planId !== activePlan?.plan.planId || day.active?.plan.revision !== activePlan?.plan.revision)
    .map(day => day.date), [governedWeek, activePlan]);
  // A later plan in the week whose saved moves could not be read shows its default dates.
  const laterPlanOverlayInvalid = governedWeek.some(day => day.active?.placementOverlayInvalid
    && (day.active.plan.planId !== activePlan?.plan.planId || day.active.plan.revision !== activePlan?.plan.revision));
  // Engine-mode critique reviews today's plan only; its findings on another plan's dates would
  // describe sessions this week does not show.
  const weekCritique = useMemo(() => critique && {
    ...critique,
    findings: critique.findings.filter(finding => finding.date === null || !datesOutsideActivePlan.includes(finding.date)),
  }, [critique, datesOutsideActivePlan]);

  const handleProposeReplacement = useCallback(
    async (sessionId: string, missedDate: string): Promise<ReplacementProposal> => {
      if (!activePlan) throw new Error('No imported plan is active.');
      const proposal = proposeReplacement(
        activePlan.plan,
        activePlan.placement,
        sessionId,
        missedDate,
        { fixedActivities },
        today,
      );
      if (proposal.outcome !== 'rescheduled' || !proposal.date) return proposal;
      // A move onto a date another plan or revision governs would vanish, so the athlete picks a
      // day instead. Dates shown this week are already resolved; a carry-forward target beyond
      // the week is resolved here before it is offered.
      const target = proposal.date;
      const shownDay = governedWeek.find(day => day.date === target);
      const targetState = shownDay ? null : await activeExternalPlanService.getActivePlanState(userId, target);
      if (targetState && targetState.status !== 'AVAILABLE' && targetState.status !== 'MISSING') {
        return {
          sessionId, missedDate, outcome: 'unresolved',
          rationale: `Which plan governs ${target} could not be verified, so this session cannot move there yet.`,
        };
      }
      const governing = shownDay ? shownDay.active : targetState?.status === 'AVAILABLE' ? targetState.data : null;
      if (governing?.plan.planId !== activePlan.plan.planId || governing?.plan.revision !== activePlan.plan.revision) {
        return {
          sessionId, missedDate, outcome: 'unresolved',
          rationale: `${target} belongs to another imported plan, so this session cannot move there.`,
        };
      }
      return proposal;
    }, [activePlan, fixedActivities, today, governedWeek, userId],
  );

  // The reset card unmounts once the repaired plan reloads; focus lands on the screen heading
  // instead of falling back to the document body (docs/standards/ui-ux.md §3.2).
  const headingRef = useRef<HTMLHeadingElement>(null);

  const persistAssignments = useCallback(
    async (assignments: ExternalPlacementAssignment[], { reportError = true }: { reportError?: boolean } = {}) => {
      if (!activePlan) return;
      setWriteError(null);
      try {
        const change = { planId: activePlan.plan.planId, revision: activePlan.plan.revision, assignments };
        // An unreadable overlay has no version to compare; resetting it replaces whatever is there.
        await (activePlan.placementOverlayInvalid
          ? externalPlanService.savePlacement(userId, change)
          : externalPlanService.savePlacement(userId, change, {}, { expectedUpdatedAt: activePlan.placement?.updatedAt ?? null }));
      } catch (err) {
        if (err instanceof PlacementChangedError) {
          // The automatic shift or a coach changed the dates since this screen loaded.
          await loadPlanData();
          onPlanChanged?.();
          setWriteError('Your plan just changed. Check the new dates and try again.');
          throw err;
        }
        console.error('Failed to save external plan placement:', err);
        // A caller with its own error surface (the overlay reset card) reports the failure once.
        if (reportError) setWriteError('That change could not be saved. Check your connection and try again.');
        throw err;
      }
      await loadPlanData();
      onPlanChanged?.();
    },
    [activePlan, userId, loadPlanData, onPlanChanged],
  );

  const handleConfirmReplacement = useCallback(
    async (proposal: ReplacementProposal, reason: PlacementReason | null) => {
      if (!activePlan) return;
      const overlay: ExternalPlanPlacement = activePlan.placement ?? {
        userId,
        planId: activePlan.plan.planId,
        revision: activePlan.plan.revision,
        assignments: [],
        updatedAt: '',
      };
      // The engine's proposal logic is unchanged; the reason is stamped on the result (Phase 3C).
      await persistAssignments(withPlacementReason(
        applyConfirmedProposal(overlay, proposal).assignments, proposal.sessionId, reason, proposal.missedDate,
      ));
    },
    [activePlan, userId, persistAssignments],
  );

  const handleChooseDate = useCallback(
    async (sessionId: string, date: string, reason: PlacementReason | null, movedFrom: string) => {
      if (!activePlan) return;
      const existing = activePlan.placement?.assignments ?? [];
      await persistAssignments([
        ...existing.filter((item) => item.sessionId !== sessionId),
        { sessionId, date, status: 'moved', reason, movedFrom },
      ]);
    },
    [activePlan, persistAssignments],
  );

  const handlePlanImported = useCallback(() => {
    setShowImport(false);
    loadPlanData();
    onPlanChanged?.();
  }, [loadPlanData, onPlanChanged]);

  const effectiveAuthorityMode = planningAuthorityMode ?? resolvePlanningAuthorityMode(decisionInput?.preferences);
  const effectiveViewMode = effectiveAuthorityMode === 'ledger' ? 'imported' : viewMode;

  const resolvedPlanningMode = useMemo(() => {
    if (!decisionInput || effectiveAuthorityMode === 'ledger') return undefined;
    const events = mapGoalsToUserEvents(decisionInput.activeGoals);
    const todayPhase = evaluatePeriodizationPhase(events, today);
    return resolvePlanningContext(decisionInput.trainingIntentProfile, todayPhase, today).mode;
  }, [decisionInput, effectiveAuthorityMode, today]);

  const safetyCheckinStatus = useMemo(
    () => getMinimumSafetyCheckinStatus(decisionInput?.subjectiveCheckin),
    [decisionInput?.subjectiveCheckin],
  );
  const canGenerateAdaptiveForecast = canGenerateNormalRecommendation(safetyCheckinStatus);
  const wearableRepairAction = wearableForecastBlock?.repairAction;

  // #487: compare the imported coach prescription with the same-day ranked adaptive
  // recommendation that seeds the tomorrow-forward forecast. Do not search
  // `weekAheadPlan.days` for today: that collection intentionally starts tomorrow.
  const authorityBanner = useMemo((): AuthorityBannerInput | null => {
    // An unreadable overlay means today's coach session is not known; do not compare it.
    if (effectiveAuthorityMode === 'ledger' || !activePlan || activePlan.placementOverlayInvalid || !adaptiveTodayRecommendation) return null;
    const coachTodaySessions = activePlan.placed.filter(
      (item) => item.date === today && occupiesDate(item.status),
    );
    return {
      hasImportedPlan: true,
      coachSessionTitleToday: coachTodaySessions.length > 0
        ? coachTodaySessions.map(item => item.session.title).join(' + ')
        : null,
      coachHasExplicitRestToday: coachTodaySessions.length === 0 && externalRestContextForDate(activePlan, today) !== null,
      adaptiveModeToday: adaptiveTodayRecommendation.mode,
      adaptiveTitleToday: adaptiveTodayRecommendation.template.title ?? null,
      coachFlaggedToday: (critique?.findings ?? []).some((finding) => finding.date === today),
    };
  }, [effectiveAuthorityMode, activePlan, adaptiveTodayRecommendation, critique, today]);

  return (
    <div className="plan-view-container">
      <div className="plan-view-header">
        <div className="plan-view-title-group">
          <span className="plan-view-badge">Week Architecture</span>
          <h2 className="plan-view-heading" ref={headingRef} tabIndex={-1}>{SCREEN_LABELS.plan}</h2>
          <p className="plan-week-range">Next 7 days · {formatWeekRange(today)}</p>
        </div>
        <div className="plan-header-actions">
          <button
            type="button"
            className="plan-toggle-import-btn"
            onClick={() => setShowImport((prev) => !prev)}
          >
            {showImport ? '✕ Close Import' : activePlan ? '📥 Revise Plan' : '📥 Import Plan'}
          </button>
        </div>
      </div>

      {showImport && (
        <section className="plan-import-section" aria-label="Plan import and revision tool">
          <ExternalPlanImport userId={userId} onImported={handlePlanImported} />
        </section>
      )}

      {!loading && !loadError && !forecastUnavailable && authorityBanner && effectiveAuthorityMode === 'engine' && (
        <PlanAuthorityBanner
          {...authorityBanner}
          onViewHome={onNavigate ? () => onNavigate('home') : undefined}
        />
      )}

      {weekHasPlan && effectiveAuthorityMode === 'engine' && (
        <div className="plan-view-mode-tabs" role="tablist" aria-label="Training plan views">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'imported'}
            className={`plan-tab-btn ${viewMode === 'imported' ? 'active' : ''}`}
            onClick={() => setViewMode('imported')}
          >
            📋 Coach's Plan ({weekPlanTitle})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'ai_forecast'}
            className={`plan-tab-btn ${viewMode === 'ai_forecast' ? 'active' : ''}`}
            onClick={() => setViewMode('ai_forecast')}
          >
            🤖 AI Adaptive Forecast (7 Days)
          </button>
        </div>
      )}

      {loading ? (
        <div className="plan-loading-state">
          <p>{effectiveAuthorityMode === 'ledger' ? 'Loading active plan…' : 'Loading active plan & weekly forecast…'}</p>
        </div>
      ) : loadError ? (
        <div className="plan-error-card">
          <p className="plan-error-message">⚠️ {loadError}</p>
          <button type="button" className="plan-retry-btn" onClick={loadPlanData}>
            🔄 Retry
          </button>
        </div>
      ) : forecastUnavailable ? (
        <div className="plan-unavailable-card">
          <h3>{effectiveAuthorityMode === 'ledger' ? 'Plan Unavailable' : '7-Day Forecast Unavailable'}</h3>
          <p className="plan-unavailable-message">{forecastUnavailable}</p>
          {forecastRepairTargets.length > 0 && (
            <p className="plan-unavailable-message">
              {forecastRepairTargets.some(target => target.kind === 'resync')
                ? 'Forcing a fresh Garmin sync below re-writes the flagged data and clears this error.'
                : 'Re-saving the flagged data below re-validates it and clears this error.'}
            </p>
          )}
          <div className="plan-unavailable-actions">
            {forecastRepairTargets.map(target => target.kind === 'navigate' ? (
              onNavigate && (
                <button
                  key={target.screen}
                  type="button"
                  className="plan-retry-btn"
                  onClick={() => onNavigate(target.screen)}
                >
                  {target.label} →
                </button>
              )
            ) : (
              <GarminSyncNowButton key="resync" userId={userId} onSynced={loadPlanData} />
            ))}
            {planImportRepairOffered && (
              <button type="button" className="plan-retry-btn" onClick={() => setShowImport(true)}>
                📥 Import corrected plan
              </button>
            )}
            {planImportRepairOffered && unreadablePlanId && (
              <RecoveryAction label="Remove unreadable plan" confirmLabel="Remove"
                question="The app stops using this plan. Your logged training and any other plans stay. This cannot be undone. Import the corrected plan with a new plan ID."
                onConfirm={async () => { await externalPlanService.removePlan(userId, unreadablePlanId); await loadPlanData(); }} />
            )}
            <button type="button" className="plan-retry-btn" onClick={loadPlanData}>
              🔄 Retry
            </button>
          </div>
        </div>
      ) : weekHasPlan && effectiveViewMode === 'imported' ? (
        <div className="plan-active-content">
          {activePlan?.placementOverlayInvalid && (
            <PlacementOverlayRecoveryCard
              onReset={async () => {
                await persistAssignments([], { reportError: false });
                headingRef.current?.focus();
              }}
              disabled={clinicalEscalationRequired}
            />
          )}
          {laterPlanOverlayInvalid && (
            <p className="external-week-error" role="status">
              Saved moves for a plan later this week could not be read, so its sessions show at the dates the plan itself sets.
            </p>
          )}
          <ExternalPlanWeek
            userId={userId}
            planTitle={weekPlanTitle}
            weekStartDate={today}
            placed={weekPlacedSessions}
            unavailableDates={datesOutsideActivePlan}
            restDates={weekRestDates}
            critique={weekCritique}
            today={today}
            fixedActivities={fixedActivities}
            onProposeReplacement={handleProposeReplacement}
            onConfirmReplacement={handleConfirmReplacement}
            onChooseDate={handleChooseDate}
            writeError={writeError}
            clinicalEscalationRequired={clinicalEscalationRequired}
          />
        </div>
      ) : effectiveAuthorityMode === 'ledger' ? (
        <WeekAheadStrip
          plan={null}
          externalPlan={null}
          planningAuthorityMode="ledger"
          onImportPlan={() => setShowImport(true)}
        />
      ) : (
        <div className="plan-evergreen-content">
          <div className="plan-evergreen-banner">
            <div className="plan-evergreen-text">
              <h3>🤖 AI Adaptive Training Schedule</h3>
              <p>
                {activePlan
                  ? 'Alternative 7-day projection dynamically optimized by the engine.'
                  : 'The engine dynamically prescribes and balances workouts across your microcycle objectives based on your daily check-in, available recovery data, and training goals.'}
              </p>
            </div>
          </div>

          {wearableForecastBlock ? (
            <div className="plan-missing-recovery-card">
              <p>📊 {wearableForecastBlock.message}</p>
              <div className="plan-unavailable-actions">
                {wearableRepairAction?.kind === 'navigate' && onNavigate && (
                  <button
                    type="button"
                    className="plan-retry-btn"
                    onClick={() => onNavigate(wearableRepairAction.screen)}
                  >
                    {wearableRepairAction.label} →
                  </button>
                )}
                {wearableForecastBlock.canResync && (
                  <GarminSyncNowButton userId={userId} onSynced={loadPlanData} />
                )}
                <button type="button" className="plan-retry-btn" onClick={loadPlanData}>
                  🔄 Retry
                </button>
              </div>
            </div>
          ) : !canGenerateAdaptiveForecast ? (
            <div className="plan-missing-checkin-card">
              <p>
                📋 Complete today's safety check-in to compute the dynamic 7-day adaptive forecast.
              </p>
              {onNavigate && (
                <button
                  type="button"
                  className="plan-complete-checkin-btn"
                  onClick={() => onNavigate('checkin')}
                >
                  Complete Morning Check-in →
                </button>
              )}
            </div>
          ) : (
            <WeekAheadStrip
              plan={weekAheadPlan}
              nextDayPlan={nextDayPlan}
              selectedTier={selectedNextDayTier}
              onSelectTier={setSelectedNextDayTier}
              trainingIntentProfile={decisionInput?.trainingIntentProfile}
              scheduleOverlays={decisionInput?.scheduleOverlays}
              planningMode={resolvedPlanningMode}
            />
          )}
        </div>
      )}
      <ScheduleOverlayCard userId={userId} onChanged={loadPlanData} />
      <ScheduleWindowsCard userId={userId} onChanged={loadPlanData} />
    </div>
  );
};
