import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import './App.css';
import './index.css';
const Home = lazy(() => import('./components/Home').then(m => ({ default: m.Home })));
import type { PreparedSessionLaunch } from './components/session/SessionDestinationSheet';
import { decisionComposer } from './engine/composer';
import { hasCompletedSubjectiveCheckinForDecision } from './engine/checkinCompletion';
import type { HealthAnomalyAssessmentRevision } from './derived/flags/illnessAnomaly/healthAnomalyModels';
import type { DailyDecisionInput } from './engine/models';
import type { CapabilityMaintenanceResult } from './engine/capabilityMaintenance';
import type { SessionDefinition, SessionExecution, SessionIntent } from './sessions/models';
import type { Screen } from './types/navigation';
import { readScreenRoute, requiresCurrentCheckin, screenRouteUrl } from './types/screenRoute';
import { useAuth } from './contexts/AuthContext';
import { LoginScreen } from './components/LoginScreen';
import { Header } from './components/Header';
import { MobileNav } from './components/MobileNav';
import { getLocalDateString } from './utils/localDate';
import { strengthSessionService } from './services/strengthSessionService';
import { sessionExecutionService } from './services/sessionExecutionService';
import { assessmentAttemptService } from './services/assessmentAttemptService';
import { runConfiguredHealthAnomalyShadow } from './services/healthAnomalyRuntime';
import { FLAG_INPUTS_CHANGED, notifyFlagInputsChanged } from './services/flagCaptureRuntime';
import { resolveSessionDefinition } from './sessions/sessionDefinitionResolver';
import { OnboardingWizard } from './components/OnboardingWizard';
import { createDailyShift, readHasCoach } from './coaching/athleteDay';
import { CoachConfirmDialog } from './components/coaching/CoachConfirmDialog';
import type { ShiftOutcome } from './planShift/planShiftService';

const DailyCheckin = lazy(() => import('./components/DailyCheckin').then(m => ({ default: m.DailyCheckin })));
const Goals = lazy(() => import('./components/Goals').then(m => ({ default: m.Goals })));
const TrainingSettings = lazy(() => import('./components/TrainingSettings').then(m => ({ default: m.TrainingSettings })));
const Preferences = lazy(() => import('./components/Preferences').then(m => ({ default: m.Preferences })));
const DataView = lazy(() => import('./components/DataView').then(m => ({ default: m.DataView })));
const HealthAnomalyShadowPanel = lazy(() => import('./components/HealthAnomalyShadowPanel').then(m => ({ default: m.HealthAnomalyShadowPanel })));
const IdentityReviewCard = lazy(() => import('./components/IdentityReviewCard').then(m => ({ default: m.IdentityReviewCard })));
const PlanView = lazy(() => import('./components/PlanView').then(m => ({ default: m.PlanView })));
const StrengthOverloadHistory = lazy(() => import('./components/StrengthOverloadHistory').then(m => ({ default: m.StrengthOverloadHistory })));
const SessionRunner = lazy(() => import('./components/session/SessionRunner').then(m => ({ default: m.SessionRunner })));
const ManualSessionBuilder = lazy(() => import('./components/session/ManualSessionBuilder').then(m => ({ default: m.ManualSessionBuilder })));
const SessionJsonImport = lazy(() => import('./components/session/SessionJsonImport').then(m => ({ default: m.SessionJsonImport })));
const CoachHome = lazy(() => import('./components/coaching/CoachHome').then(m => ({ default: m.CoachHome })));
const TestingWorkflow = lazy(() => import('./components/testing/TestingWorkflow').then(m => ({ default: m.TestingWorkflow })));

import { SessionHistoryTabs } from './components/session/SessionHistoryTabs';
import { getOnboardingDoneStorageKey, isOnboardingDismissedForUser } from './utils/onboardingStorage';

function App() {
  const { userId, authPhase } = useAuth();
  const [screen, setScreen] = useState<Screen>('home');
  const [decisionInput, setDecisionInput] = useState<DailyDecisionInput | null>(null);
  const [capabilityMaintenanceResolution, setCapabilityMaintenanceResolution] = useState<{
    userId: string;
    date: string;
    result: CapabilityMaintenanceResult | null;
  } | null>(null);
  const recordCapabilityMaintenance = useCallback((resolvedUserId: string, date: string, result: CapabilityMaintenanceResult | null) => {
    setCapabilityMaintenanceResolution({ userId: resolvedUserId, date, result });
  }, []);
  const [healthAnomalyShadowRevision, setHealthAnomalyShadowRevision] = useState<HealthAnomalyAssessmentRevision | null>(null);
  const [desktopSettingsOpen, setDesktopSettingsOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [initialRouteUserId, setInitialRouteUserId] = useState<string | null>(null);
  const initialRouteUserIdRef = useRef<string | null>(null);
  const lastRoutedDate = useRef<string | null>(null);
  const completedCheckinDate = useRef<string | null>(null);
  const decisionInputRequestRevision = useRef(0);
  const activeUserIdRef = useRef<string | null>(userId);
  const currentScreenRef = useRef<Screen>(screen);
  // M3.4/M2.7 cutover: legacy Strength v1 remains a permanent read format, but it no longer
  // owns a second live runner. An already-open pre-cutover document is surfaced only so the
  // athlete can close it without losing its partial sets; all new execution uses SessionRunner.
  const [legacyStrengthSessionId, setLegacyStrengthSessionId] = useState<string | null>(null);
  const [activeStructuredSession, setActiveStructuredSessionState] = useState<SessionExecution | null>(null);
  const activeWorkoutRef = useRef(false);
  const startupSessionLookup = useRef<Promise<SessionExecution | null> | null>(null);
  const setActiveStructuredSession = useCallback((session: SessionExecution | null) => {
    activeWorkoutRef.current = session?.state === 'in_progress';
    setActiveStructuredSessionState(session);
  }, []);
  const [activeStructuredIntent, setActiveStructuredIntent] = useState<SessionIntent | null>(null);
  const [sessionAuthoringMode, setSessionAuthoringMode] = useState<'import' | 'manual' | null>(null);
  const [sessionAuthoringDefinition, setSessionAuthoringDefinition] = useState<SessionDefinition | null>(null);
  const [sessionLaunch, setSessionLaunch] = useState<PreparedSessionLaunch | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => isOnboardingDismissedForUser(userId));
  // ADR-0055. The shift is checked before Home opens, once per day, outside active sessions.
  const [hasCoach, setHasCoach] = useState(false);
  const [shiftOutcome, setShiftOutcome] = useState<ShiftOutcome | null>(null);
  const [planJustChanged, setPlanJustChanged] = useState(false);
  const [planEpoch, setPlanEpoch] = useState(0);
  const [dailyShift] = useState(createDailyShift);
  const isSessionRunning = activeStructuredSession?.state === 'in_progress';
  // A coach's draft lives in memory only, so leaving its screen asks first.
  const isCoachDraftDirtyRef = useRef(false);
  const setCoachDraftDirty = useCallback((dirty: boolean) => { isCoachDraftDirtyRef.current = dirty; }, []);
  const [pendingLeave, setPendingLeave] = useState<Screen | null>(null);

  const loadDecisionInput = useCallback(async (reopened = false) => {
    if (!userId) return;
    const requestUserId = userId;
    const requestRevision = ++decisionInputRequestRevision.current;

    // Capture is independent of recommendation composition and remains account-scoped.
    void import('./services/flagCaptureService').then(module => {
      if (activeUserIdRef.current === requestUserId) module.captureCurrentFlags(requestUserId);
    }).catch(() => console.warn('Flag capture could not start.'));

    try {
      const applyShiftOutcome = (outcome: ShiftOutcome | null) => {
        if (outcome && activeUserIdRef.current === requestUserId) setShiftOutcome(outcome);
      };
      const runShift = async () => {
        // Coach status and daily input are independent of workout resume and plan placement.
        // Wait for workout discovery here so neither shifting nor routing interrupts a workout.
        if (initialRouteUserIdRef.current !== requestUserId) await startupSessionLookup.current;
        if (activeUserIdRef.current !== requestUserId || decisionInputRequestRevision.current !== requestRevision) return;
        applyShiftOutcome(await dailyShift.run(requestUserId, getLocalDateString(), late => {
          applyShiftOutcome(late);
          // Home already opened with the stored dates, so it has to read the plan again if they moved.
          if (late.kind === 'shifted') setPlanEpoch(current => current + 1);
        }));
      };
      const [coachState, shiftResult, composition] = await Promise.allSettled([
        readHasCoach(requestUserId),
        runShift(),
        decisionComposer.composeDailyDecisionInput(requestUserId),
      ]);
      if (
        activeUserIdRef.current !== requestUserId
        || decisionInputRequestRevision.current !== requestRevision
      ) {
        return;
      }

      if (coachState.status === 'rejected') throw coachState.reason;
      if (shiftResult.status === 'rejected') throw shiftResult.reason;
      setHasCoach(coachState.value === true);
      if (composition.status === 'rejected') throw composition.reason;

      const input = composition.value;
      const checkinComplete = hasCompletedSubjectiveCheckinForDecision(input);
      completedCheckinDate.current = checkinComplete ? input.date : null;
      setDecisionInput(input);

      // The initial route is resolved before the dashboard is allowed to mount, avoiding a
      // flash (and unnecessary recommendation work) on Home before a pending check-in wins.
      // On a later calendar day we only auto-route while the athlete is already on Home or
      // Check-in, so a refresh can never eject an in-progress session or another workflow.
      const needsInitialRoute = initialRouteUserIdRef.current !== requestUserId;
      const needsDailyRoute = lastRoutedDate.current !== input.date;
      const isSafeAutoRouteScreen = currentScreenRef.current === 'home' || currentScreenRef.current === 'checkin';
      const checkinRequired = !activeWorkoutRef.current && requiresCurrentCheckin(
        input.date, checkinComplete, getLocalDateString(),
      );
      const shouldPromptOnReopen = reopened && document.visibilityState === 'visible'
        && currentScreenRef.current === 'home' && checkinRequired;
      if (needsInitialRoute || (needsDailyRoute && isSafeAutoRouteScreen && !activeWorkoutRef.current) || shouldPromptOnReopen) {
        const nextScreen: Screen = checkinRequired
          ? 'checkin'
          : needsInitialRoute
            ? readScreenRoute(window.location) ?? 'home'
            : 'home';
        currentScreenRef.current = nextScreen;
        setScreen(nextScreen);
        window.history.replaceState(window.history.state, '', screenRouteUrl(window.location, nextScreen));
        initialRouteUserIdRef.current = requestUserId;
        lastRoutedDate.current = input.date;
        setInitialRouteUserId(requestUserId);
      }

      // Run configured health anomaly evaluation (`visible-v1` by default, or `shadow-v1`)
      // off the critical readiness path and share the persisted revision with Home and DataView
      // without changing decision-engine training recommendation selection (HA9).
      void runConfiguredHealthAnomalyShadow(requestUserId, input.date)
        .then(result => {
          if (
            result
            && activeUserIdRef.current === requestUserId
            && decisionInputRequestRevision.current === requestRevision
          ) {
            setHealthAnomalyShadowRevision(result.revision);
            notifyFlagInputsChanged(requestUserId);
          }
        })
        .catch(error => {
          console.error('Error collecting health anomaly shadow evidence:', error);
        });
    } catch (error) {
      if (
        activeUserIdRef.current !== requestUserId
        || decisionInputRequestRevision.current !== requestRevision
      ) {
        return;
      }
      console.error('Error loading decision input:', error);
      // If the initial composition is unavailable we cannot prove today's check-in is
      // complete, so fail toward Check-in. That screen reads the daily document directly
      // and still exposes a Dashboard escape hatch if its own data source is unavailable.
      if (initialRouteUserIdRef.current !== requestUserId) {
        initialRouteUserIdRef.current = requestUserId;
        lastRoutedDate.current = getLocalDateString();
        const fallbackScreen: Screen = activeWorkoutRef.current ? readScreenRoute(window.location) ?? 'home' : 'checkin';
        currentScreenRef.current = fallbackScreen;
        setScreen(fallbackScreen);
        window.history.replaceState(window.history.state, '', screenRouteUrl(window.location, fallbackScreen));
        setInitialRouteUserId(requestUserId);
      }
    }
  }, [userId, dailyShift]);

  useEffect(() => {
    // A check that was due while a session ran happens as soon as it ends.
    if (dailyShift.setSessionRunning(isSessionRunning)) {
      void loadDecisionInput().then(() => setPlanEpoch(current => current + 1));
    }
  }, [isSessionRunning, dailyShift, loadDecisionInput]);

  /** The plan, or an answer about it, changed on this screen. */
  const reloadPlan = useCallback(async () => {
    setPlanJustChanged(false);
    dailyShift.reset();
    await loadDecisionInput();
    setPlanEpoch(current => current + 1);
    document.querySelector<HTMLElement>('main')?.focus();
  }, [dailyShift, loadDecisionInput]);

  useEffect(() => {
    if (!userId || authPhase !== 'AUTHENTICATED') return;
    const capture = (event: Event) => {
      if ((event as CustomEvent<{ userId: string }>).detail.userId !== userId) return;
      void import('./services/flagCaptureService').then(module => {
        if (activeUserIdRef.current === userId) module.captureCurrentFlags(userId);
      }).catch(() => console.warn('Flag capture could not start.'));
    };
    window.addEventListener(FLAG_INPUTS_CHANGED, capture);
    return () => window.removeEventListener(FLAG_INPUTS_CHANGED, capture);
  }, [userId, authPhase]);

  useEffect(() => {
    // Keep the async identity guard in effect-space rather than mutating a ref during render.
    // This effect is declared before the load effect below, so a newly authenticated identity
    // is installed before its first decision composition starts.
    activeUserIdRef.current = userId;

    // Invalidate any outstanding decision composition before resetting identity-scoped UI.
    // This prevents a slow response from the previous account (or an older same-account
    // refresh) from replacing current decision data or driving navigation after the switch.
    decisionInputRequestRevision.current += 1;
    initialRouteUserIdRef.current = null;
    lastRoutedDate.current = null;
    completedCheckinDate.current = null;
    setInitialRouteUserId(null);
    setDecisionInput(null);
    setCapabilityMaintenanceResolution(null);
    setHealthAnomalyShadowRevision(null);

    // Clear synchronously on every identity change so a resolved session from a previous
    // account can never be shown, or acted on, under a newly signed-in userId.
    setLegacyStrengthSessionId(null);
    startupSessionLookup.current = null;
    setActiveStructuredSession(null);
    setActiveStructuredIntent(null);
    // A session definition being authored (imported or manually built) belongs to the
    // previous account. Clearing it here prevents a newly signed-in userId from saving
    // the prior account's in-progress definition under its own identity.
    setSessionAuthoringMode(null);
    setSessionAuthoringDefinition(null);
    setSessionLaunch(null);
    setDesktopSettingsOpen(false);
    setMobileMoreOpen(false);
    currentScreenRef.current = 'home';
    setScreen('home');
    setOnboardingDismissed(isOnboardingDismissedForUser(userId));
    if (!userId || authPhase !== 'AUTHENTICATED') return;
    let cancelled = false;
    // The legacy read only exposes an action to close a pre-cutover document.
    void strengthSessionService.findActiveSession(userId).catch(() => null).then(legacyStrength => {
      if (!cancelled) setLegacyStrengthSessionId(legacyStrength?.sessionId ?? null);
    });
    startupSessionLookup.current = sessionExecutionService.findInProgressExecution(userId)
      .catch(() => null)
      .then(structured => {
        if (cancelled) return null;
        setActiveStructuredSession(structured);
        dailyShift.setSessionRunning(activeWorkoutRef.current);
        return structured;
      });
    void startupSessionLookup.current.then(async structured => {
      if (cancelled) return;
      if (structured?.state === 'in_progress' && structured.occurrenceId) {
        try {
          const attempt = await assessmentAttemptService.findInProgressAttempt(
            userId,
            `occurrence:${structured.occurrenceId}`,
          );
          if (!cancelled && attempt) {
            setActiveStructuredIntent('testing');
            return;
          }
        } catch {
          // Resolving the stored session definition below remains the fallback.
        }
      }
      if (structured?.prescriptionHash) {
        try {
          const definition = await resolveSessionDefinition(userId, structured.sessionSource, structured.prescriptionHash);
          if (!cancelled && definition.status === 'AVAILABLE') setActiveStructuredIntent(definition.data.intent);
        } catch {
          // Resume remains available as a generic structured session if the exact definition
          // cannot currently be resolved; the runner itself retains the fail-closed handling.
        }
      }
    });
    return () => { cancelled = true; };
  }, [userId, authPhase, dailyShift, setActiveStructuredSession]);

  useEffect(() => {
    if (userId && authPhase === 'AUTHENTICATED') {
      void loadDecisionInput();
    }
  }, [userId, authPhase, loadDecisionInput]);

  useEffect(() => {
    if (!userId || authPhase !== 'AUTHENTICATED' || initialRouteUserId !== userId) return;

    const refreshIfCalendarDayChanged = () => {
      const isSafeAutoRouteScreen = currentScreenRef.current === 'home' || currentScreenRef.current === 'checkin';
      if (isSafeAutoRouteScreen && !activeWorkoutRef.current && lastRoutedDate.current !== getLocalDateString()) {
        void loadDecisionInput();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || activeWorkoutRef.current) return;
      if (currentScreenRef.current === 'home' && completedCheckinDate.current !== getLocalDateString()) {
        void loadDecisionInput(true);
      } else {
        refreshIfCalendarDayChanged();
      }
    };

    const intervalId = window.setInterval(refreshIfCalendarDayChanged, 60_000);
    window.addEventListener('focus', refreshIfCalendarDayChanged);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshIfCalendarDayChanged);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [userId, authPhase, initialRouteUserId, loadDecisionInput]);

  const navigateToScreen = useCallback((newScreen: Screen, historyMode: 'push' | 'replace' | 'none') => {
    const screenChanged = currentScreenRef.current !== newScreen;
    currentScreenRef.current = newScreen;
    setScreen(newScreen);
    setDesktopSettingsOpen(false);
    setMobileMoreOpen(false);

    if (historyMode !== 'none') {
      const url = screenRouteUrl(window.location, newScreen);
      if (historyMode === 'push' && screenChanged) {
        window.history.pushState(window.history.state, '', url);
      } else {
        window.history.replaceState(window.history.state, '', url);
      }
    }

    // A structured execution is persisted before it becomes active. Leaving its runner by
    // Back or visible navigation minimizes it; the Resume banner restores the same execution.
    if (
      (newScreen === 'home' || newScreen === 'checkin')
      && !activeWorkoutRef.current
      && lastRoutedDate.current !== getLocalDateString()
    ) {
      void loadDecisionInput();
    }
  }, [loadDecisionInput]);

  useEffect(() => {
    if (!userId || authPhase !== 'AUTHENTICATED' || initialRouteUserId !== userId) return;
    const onPopState = () => {
      const requested = readScreenRoute(window.location);
      const resumeMismatch = requested === 'testing'
        && currentScreenRef.current === 'sessions'
        && activeStructuredSession?.state === 'in_progress'
        && activeStructuredIntent !== 'testing';
      const nextScreen: Screen = resumeMismatch ? 'home' : requested ?? 'home';
      if (isCoachDraftDirtyRef.current && nextScreen !== 'coach') {
        // The browser has already gone back: return to the draft, then ask.
        window.history.pushState(window.history.state, '', screenRouteUrl(window.location, 'coach'));
        setPendingLeave(nextScreen);
        return;
      }
      navigateToScreen(nextScreen, !requested || resumeMismatch ? 'replace' : 'none');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [activeStructuredIntent, activeStructuredSession, authPhase, initialRouteUserId, navigateToScreen, userId]);

  if (authPhase !== 'AUTHENTICATED') {
    return <LoginScreen />;
  }

  // Do not mount Home until today's completion state has chosen the first authenticated
  // screen. Besides removing the visible Home→Check-in flash, this avoids generating or
  // displaying a recommendation from incomplete subjective input before the check-in UI.
  if (!userId || initialRouteUserId !== userId) {
    return (
      <div className="app-container">
        <main className="app-content" tabIndex={-1}>
          <div className="loading-state" role="status">Loading today&apos;s check-in status...</div>
        </main>
      </div>
    );
  }

  const handleNavigate = (newScreen: Screen) => {
    if (isCoachDraftDirtyRef.current && newScreen !== 'coach') {
      setDesktopSettingsOpen(false);
      setMobileMoreOpen(false);
      setPendingLeave(newScreen);
      return;
    }
    navigateToScreen(newScreen, 'push');
  };

  const activeRunnerScreen = activeStructuredIntent === 'testing' ? 'testing' : 'sessions';
  const isWorkoutRunnerActive = isSessionRunning && screen === activeRunnerScreen;
  const dailyViewDate = decisionInput?.date ?? getLocalDateString();

  return (
    <div className="app-container">
      {!isWorkoutRunnerActive && (
        <Header
          screen={screen}
          handleNavigate={handleNavigate}
          loadDecisionInput={loadDecisionInput}
          desktopSettingsOpen={desktopSettingsOpen}
          setDesktopSettingsOpen={setDesktopSettingsOpen}
          userId={userId}
          date={decisionInput?.date ?? getLocalDateString()}
        />
      )}

      {legacyStrengthSessionId && !isWorkoutRunnerActive && (
        <div className="active-session-banner" role="status">
          <span>Legacy Strength session is still open. Its logged sets are preserved.</span>
          <button
            type="button"
            onClick={() => {
              const sessionId = legacyStrengthSessionId;
              void strengthSessionService.transitionState(userId!, sessionId, 'abandoned')
                .then(() => setLegacyStrengthSessionId(current => current === sessionId ? null : current))
                .catch((error: unknown) => console.error('Failed to close legacy Strength session:', error));
            }}
          >
            Close legacy session
          </button>
        </div>
      )}
      {isSessionRunning && !isWorkoutRunnerActive && (
          <div className="active-session-banner" role="status">
            <span>{activeStructuredIntent === 'testing' ? 'Protocol test in progress' : 'Structured session in progress'}</span>
            <button type="button" onClick={() => handleNavigate(activeRunnerScreen)}>Resume session</button>
          </div>
        )}

      <main className="app-content" tabIndex={-1}>
        {userId && !onboardingDismissed && !hasCoach && decisionInput && decisionInput.activeGoals.length === 0 && (
          <OnboardingWizard
            userId={userId}
            onCompleted={() => {
              setOnboardingDismissed(true);
              try {
                window.localStorage.setItem(getOnboardingDoneStorageKey(userId), 'true');
              } catch {
                // Ignore localStorage unavailable errors
              }
              void loadDecisionInput();
            }}
          />
        )}

        <Suspense fallback={<div className="loading-state">Loading...</div>}>

          {screen === 'home' && (
            <Home
              key={`${userId}:${dailyViewDate}:${planEpoch}`}
              userId={userId!}
              checkinComplete={decisionInput !== null && hasCompletedSubjectiveCheckinForDecision(decisionInput)}
              planChanges={{ hasCoach, shift: shiftOutcome, planJustChanged, onChanged: () => { void reloadPlan(); } }}
              onNavigate={handleNavigate}
              onCapabilityMaintenanceResolved={recordCapabilityMaintenance}
              healthAnomalyRevision={healthAnomalyShadowRevision}
              onViewData={() => {
                void loadDecisionInput();
                handleNavigate('data');
              }}
              onStartSession={async (binding, options) => {
                const definitionState = await resolveSessionDefinition(
                  userId!,
                  binding.sessionSource,
                  binding.prescriptionHash,
                );
                if (definitionState.status !== 'AVAILABLE') {
                  // Throw rather than log-and-return: H4's intraday claim (plan step 11)
                  // commits *before* this runs, so a silent return would strand the
                  // occurrence `active` with no execution and its minutes debited for the
                  // rest of the day. Every caller already handles a rejection --
                  // `MorningDecisionCard` surfaces it as `launchError`, and `Home`'s
                  // additional-session path releases the claim it just took.
                  throw new Error(`Unable to resolve the stored session prescription: ${definitionState.status}`);
                }
                const launch = {
                  definition: definitionState.data,
                  binding,
                  allowDuplicateCompleted: options?.allowDuplicateCompleted,
                };
                setSessionLaunch(launch);
                setActiveStructuredIntent(definitionState.data.intent);
                handleNavigate('sessions');
              }}
            />
          )}

          {screen === 'data' && (
            <>
              <DataView
                key={userId}
                decisionInput={decisionInput}
                capabilityMaintenance={capabilityMaintenanceResolution?.userId === userId
                  && capabilityMaintenanceResolution.date === decisionInput?.date
                  ? capabilityMaintenanceResolution.result
                  : undefined}
                userId={userId!}
                onBack={() => handleNavigate('home')}
                onRetry={() => { void loadDecisionInput(); }}
                onNavigateToBrief={() => handleNavigate('brief')}
              />
              {decisionInput && (
                <HealthAnomalyShadowPanel
                  userId={userId!}
                  decisionInput={decisionInput}
                  liveRevision={healthAnomalyShadowRevision}
                />
              )}
              {decisionInput && (
                <IdentityReviewCard userId={userId!} date={decisionInput.date} />
              )}
            </>
          )}

          {screen === 'brief' && (
            <DataView
              key={userId}
              decisionInput={decisionInput}
              capabilityMaintenance={capabilityMaintenanceResolution?.userId === userId
                && capabilityMaintenanceResolution.date === decisionInput?.date
                ? capabilityMaintenanceResolution.result
                : undefined}
              userId={userId!}
              initialTab="brief"
              onBack={() => handleNavigate('home')}
              onRetry={() => { void loadDecisionInput(); }}
            />
          )}

          {screen === 'checkin' && (
            <DailyCheckin
              key={`${userId}:${dailyViewDate}`}
              userId={userId!}
              onNavigate={handleNavigate}
              onBack={() => handleNavigate('home')}
              onCheckinSaved={loadDecisionInput}
            />
          )}

          {screen === 'goals' && (
            <Goals key={userId} userId={userId!} />
          )}

          {screen === 'constraints' && (
            <TrainingSettings key={userId} userId={userId!} />
          )}

          {screen === 'preferences' && (
            <Preferences key={userId} userId={userId!} onNavigate={handleNavigate} />
          )}

          {screen === 'sessions' && (
            sessionAuthoringMode === 'import' ? (
              <SessionJsonImport
                key={userId}
                userId={userId!}
                onClose={() => setSessionAuthoringMode(null)}
                onStartExecution={session => {
                  setSessionLaunch(session);
                  setActiveStructuredIntent(session.definition.intent);
                  setSessionAuthoringMode(null);
                }}
              />
            ) : sessionAuthoringMode === 'manual' ? (
              <ManualSessionBuilder
                key={userId}
                userId={userId!}
                initialDefinition={sessionAuthoringDefinition ?? undefined}
                onClose={() => {
                  setSessionAuthoringMode(null);
                  setSessionAuthoringDefinition(null);
                }}
                onStartExecution={session => {
                  setSessionLaunch(session);
                  setActiveStructuredIntent(session.definition.intent);
                  setSessionAuthoringMode(null);
                  setSessionAuthoringDefinition(null);
                }}
              />
            ) : (
              <div className="sessions-screen-container">
                <SessionHistoryTabs
                  sessionActive={activeStructuredSession?.state === 'in_progress'}
                  session={(
                    <SessionRunner
                      key={userId}
                      userId={userId!}
                      initialSession={sessionLaunch ?? undefined}
                      onInitialSessionHandled={() => setSessionLaunch(null)}
                      onSessionMoved={() => {
                        setActiveStructuredIntent(null);
                        handleNavigate('home');
                        void reloadPlan().then(() => setPlanJustChanged(true));
                      }}
                      onImportSession={() => setSessionAuthoringMode('import')}
                      onBuildSession={definition => {
                        setSessionAuthoringDefinition(definition ?? null);
                        setSessionAuthoringMode('manual');
                      }}
                      onSessionStateChange={session => {
                        setActiveStructuredSession(session?.state === 'in_progress' ? session : null);
                        if (session && session.state !== 'in_progress') setActiveStructuredIntent(null);
                      }}
                      onClose={() => handleNavigate('home')}
                    />
                  )}
                  history={<StrengthOverloadHistory key={userId} userId={userId!} />}
                />
              </div>
            )
          )}

          {screen === 'testing' && (
            <TestingWorkflow
              key={userId}
              userId={userId!}
              onSessionStateChange={session => {
                if (session?.state === 'in_progress') {
                  setActiveStructuredSession(session);
                  setActiveStructuredIntent('testing');
                } else if (
                  session
                  && currentScreenRef.current === 'testing'
                  && activeStructuredSession?.executionId === session.executionId
                ) {
                  setActiveStructuredSession(null);
                  setActiveStructuredIntent(null);
                }
              }}
              onClose={() => handleNavigate('home')}
            />
          )}

          {screen === 'coach' && (
            <>
              <CoachHome key={userId} userId={userId!} onDirtyChange={setCoachDraftDirty} />
              {pendingLeave && (
                <CoachConfirmDialog
                  title="Discard changes?"
                  message="Your changes are not saved."
                  confirmLabel="Discard changes"
                  onConfirm={() => {
                    isCoachDraftDirtyRef.current = false;
                    setPendingLeave(null);
                    navigateToScreen(pendingLeave, 'push');
                  }}
                  onCancel={() => setPendingLeave(null)}
                />
              )}
            </>
          )}

          {screen === 'plan' && (
            <PlanView
              key={userId}
              userId={userId!}
              onNavigate={handleNavigate}
              onCapabilityMaintenanceResolved={recordCapabilityMaintenance}
              onPlanChanged={() => {
                dailyShift.reset();
                void loadDecisionInput();
              }}
            />
          )}
        </Suspense>
      </main>

      {!(
        screen === 'checkin' ||
        isWorkoutRunnerActive
      ) && (
        <MobileNav
          screen={screen}
          handleNavigate={handleNavigate}
          loadDecisionInput={loadDecisionInput}
          mobileMoreOpen={mobileMoreOpen}
          setMobileMoreOpen={setMobileMoreOpen}
        />
      )}
    </div>
  );
}

export default App;
