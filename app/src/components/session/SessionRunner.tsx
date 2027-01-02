import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RangeOrNumber, SessionDefinition, SessionEntry, SessionEntryPayload, SessionExecution, SessionReferenceBinding, SessionStep } from '../../sessions/models';
import type { SessionStepSummary } from '../../workouts/strengthSessionEntry';
import { projectSessionProgress } from '../../sessions/sessionProgressProjection';
import { useSessionRunner } from '../../hooks/useSessionRunner';
import { SessionMovedError } from '../../planShift/errors';
import { OVERLOAD_HISTORY_WINDOW_DAYS, useOverloadHistory } from '../../hooks/useOverloadHistory';
import {
    formatLastTimeComparison,
    resolveRunnerLastTime,
    resolveRunnerPrefillSet,
    type ExerciseIdentity,
} from '../../workouts/overloadHistory';
import { resolveStepInputProfile } from '../../sessions/inputProfiles';
import { comparePlannedVsPerformed } from '../../sessions/performedComparison';
import { resolveEffectiveChoiceEntries } from '../../sessions/choiceResolution';
import { formatSessionLoad } from '../../sessions/loadDisplay';
import { RepetitionInputCard } from './inputs/RepetitionInputCard';
import { DurationInputCard } from './inputs/DurationInputCard';
import { DistanceInputCard } from './inputs/DistanceInputCard';
import { CheckoffInputCard } from './inputs/CheckoffInputCard';
import { SessionCompletionSheet } from './SessionCompletionSheet';
import { useOverlayDialog } from '../useOverlayDialog';

import { sessionDefinitionService, type SessionDefinitionHeader } from '../../services/sessionDefinitionService';
import { prepareUnplannedSessionLaunch } from '../../services/sessionAuthoringService';
import { archivedSavedDefinitionError } from '../../sessions/sessionLaunch';
import { targetEntriesForGroupStep } from '../../sessions/groupProgression';
import { completedPrescribedSets, nextHoldSide } from '../../sessions/workSets';
import { stepName } from '../../sessions/stepDisplay';
import { describeStepNavigatorProgress } from '../../sessions/stepNavigatorProgress';
import { GroupProgress } from './GroupProgress';
import { ChoiceCard } from './ChoiceCard';
import { SessionEntryActions } from './SessionEntryActions';
import { ExerciseSwapModal } from './ExerciseSwapModal';
import { isAddedExercisesBlock, isAddedStep } from '../../sessions/addedExerciseStep';
import { adjacentStepMove, applyStepMove, canApplyStepMove, isReorderableBlock, type StepMove } from '../../sessions/stepReorder';
import { SessionDefinitionPreview } from './SessionDefinitionPreview';
import { FlagStrip } from '../FlagStrip';
import { resolveTodayFlagStripItems, type FlagStripItem } from '../../derived/flags/flagStripItems';
import { evaluateIllnessRiskSymptom } from '../../derived/flags/illnessRiskSymptom';
import { evaluateInjuryConstraintTouchesSession } from '../../derived/flags/injuryConstraintTouchesSession';
import type { PersistedFlagEvaluation } from '../../ledger/flagEvaluation';
import type { DailySubjectiveCheckin, InjuryConstraint } from '../../ledger/models';
import { hasRecordedRedFlag } from '../../ledger/redFlagPause';
import { checkinService } from '../../services/checkinService';
import { flagEvaluationRepository } from '../../services/flagEvaluationPersistence';
import { trainingSettingsService } from '../../services/trainingSettingsService';
import { getLocalDateString } from '../../utils/localDate';
import { isSoundEnabled, setSoundEnabled } from '../../utils/audioFeedback';
import { SCREEN_LABELS } from '../../types/navigation';
import { mayHaveUnsavedSets, nextSyncAnnouncement } from './syncAnnouncement';
import './SessionRunner.css';

// Import positive fixtures for quick unplanned session launch
import fixture01 from '../../sessions/fixtures/01-full-body-maintenance.json';
import fixture02 from '../../sessions/fixtures/02-lower-olympic-variants.json';
import fixture03 from '../../sessions/fixtures/03-upper-body-absorption-and-spin.json';
import fixture04 from '../../sessions/fixtures/04-friday-field-drills.json';
import fixture05 from '../../sessions/fixtures/05-timed-trunk-and-tissue.json';
import fixture06 from '../../sessions/fixtures/06-protocol-locked-sprint-jump-test.json';
import fixture08 from '../../sessions/fixtures/08-recovery-spin-companion.json';
import { runExclusive } from '../../utils/runExclusive';
import { loggedSetLabel, sameExerciseRef } from '../../sessions/setUndoState';
import { LoggedSetUndoBanner } from './LoggedSetUndoBanner';


/** Blank exercise the add-exercise dialog fills in from the chosen exercise's catalog facets. */
const ADD_EXERCISE_BASE_STEP: SessionStep = { id: 'new-added-exercise', kind: 'exercise' };
/** "Moved Nordic curl after Back squat." Naming the neighbour makes every successful move's
 * announcement distinct, so a screen reader re-announces repeated moves of the same step. */
function describeMove(definition: SessionDefinition, move: StepMove): string {
    const steps = definition.blocks.flatMap(block => block.steps);
    const moved = steps.find(step => step.id === move.stepId);
    const neighbour = steps.find(step => step.id === move.targetStepId);
    // The new position keeps repeated moves past same-named steps distinct for screen readers.
    const after = applyStepMove(definition.blocks, move).flatMap(block => block.steps);
    const position = after.findIndex(step => step.id === move.stepId) + 1;
    const where = position > 0 ? `, now ${position} of ${after.length}` : '';
    return moved && neighbour ? `Moved ${stepName(moved)} ${move.position} ${stepName(neighbour)}${where}.` : 'Step moved.';
}

/** Changes when a swap changes the step's exercise, so per-side split/RPE/load drafts typed for
 * one exercise are never logged against its replacement (the step id survives a swap). */
function exerciseIdentity(step: SessionStep): string {
    const ref = step.exerciseRef;
    return !ref ? 'none' : ref.kind === 'catalog' ? `catalog:${ref.exerciseId}` : `free:${ref.name}`;
}

/** Private drag payload type, so only a dragged step pill is accepted as a drop. */
const STEP_DRAG_MIME = 'application/x-session-step-id';

const AVAILABLE_FIXTURES: SessionDefinition[] = [
    fixture01 as unknown as SessionDefinition,
    fixture02 as unknown as SessionDefinition,
    fixture03 as unknown as SessionDefinition,
    fixture04 as unknown as SessionDefinition,
    fixture05 as unknown as SessionDefinition,
    fixture06 as unknown as SessionDefinition,
    fixture08 as unknown as SessionDefinition,
];

function formatRange(value: RangeOrNumber): string {
    return typeof value === 'number' ? String(value) : `${value.min}–${value.max}`;
}

/** M4.3: `notEarlierThanMinutesAfter` is an authored timing constraint (e.g. tissue/hydration
 * recovery before a companion), not just documentation -- a companion with none set is always
 * eligible immediately. */
function isCompanionEligibleNow(
    companion: { notEarlierThanMinutesAfter?: number },
    finishedAt: number,
    now: number,
): boolean {
    if (companion.notEarlierThanMinutesAfter === undefined) return true;
    return now >= finishedAt + companion.notEarlierThanMinutesAfter * 60_000;
}

function formatEffort(step: SessionStep): string | null {
    const effort = step.effort;
    if (!effort) return null;

    if (effort.kind === 'rpe' && effort.target !== undefined) return `RPE ${formatRange(effort.target)}`;
    if (effort.kind === 'rir' && effort.target !== undefined) return `${formatRange(effort.target)} RIR`;
    if (effort.rpe !== undefined) return `RPE ${formatRange(effort.rpe)}`;
    if (effort.rir !== undefined) return `${formatRange(effort.rir)} RIR`;
    return null;
}

function formatTempoBreakdown(tempo: string): string {
    const cleaned = tempo.replace(/-/g, '');
    if (cleaned.length === 4) {
        const [ecc, pauseBottom, con, pauseTop] = cleaned.split('');
        const conText = con.toUpperCase() === 'X' ? 'Explosive' : `${con}s`;
        return `${tempo} (${ecc}s Lower · ${pauseBottom}s Pause · ${conText} Lift · ${pauseTop}s Top)`;
    }
    return tempo;
}

/**
 * A prescribed load is stronger information than a historical overload suggestion. Keep an
 * athlete-entered value across consecutive sets and allow an exact authored mass to populate the
 * field, but never turn bodyweight/descriptive/percentage instructions into unrelated kilograms.
 */
export function resolveRepetitionWeightSuggestion(
    step: SessionStep,
    latestWeightKg?: number,
    historicalWeightKg?: number,
): number | undefined {
    if (latestWeightKg !== undefined) return latestWeightKg;
    if (step.load?.kind === 'mass' && typeof step.load.kg === 'number') return step.load.kg;
    if (step.load !== undefined) return undefined;
    return historicalWeightKg;
}

/**
 * Resolve the work that is actually due when the advisory rest timer is visible. Sequential
 * multi-set work stays on the current exercise until its sets are complete; rotating groups use
 * persisted group progress before falling through to the next block.
 */
export function resolveRestPreviewStep(
    definition: SessionDefinition,
    entries: readonly SessionEntry[],
    activeBlockIndex: number,
    activeStepIndex: number,
): SessionStep | null {
    const activeStep = definition.blocks[activeBlockIndex]?.steps[activeStepIndex];
    const activeBlock = definition.blocks[activeBlockIndex];
    if (activeStep && activeBlock
        && completedPrescribedSets(activeStep, entries) < targetEntriesForGroupStep(activeBlock, activeStep)) return activeStep;
    const next = resolveNextDueStep(definition, entries, activeBlockIndex, activeStepIndex);
    return next ? definition.blocks[next.blockIndex].steps[next.stepIndex] : null;
}

export function resolveNextDueStep(
    definition: SessionDefinition,
    entries: readonly SessionEntry[],
    blockIndex: number,
    stepIndex: number,
): { blockIndex: number; stepIndex: number } | null {
    if (!definition.blocks[blockIndex]?.steps[stepIndex]) return null;
    const cursor = projectSessionProgress(definition, entries, { blockIndex, stepIndex });
    return cursor.requiredWorkComplete ? null : { blockIndex: cursor.blockIndex, stepIndex: cursor.stepIndex };
}

export function resolveCompanionPromptCopy(finishedTitle: string, companionCount: number): { heading: string; subheading: string } {
    // #494: companions are follow-ups to the session that just finished, never the next
    // workout block -- the prompt must say so explicitly either way the count reads.
    const companionNoun = companionCount === 1 ? 'a separately executable follow-up companion' : `${companionCount} separately executable follow-up companions`;
    return {
        heading: companionCount === 1
            ? 'Follow-up companion available'
            : 'Follow-up companions available',
        subheading: `${finishedTitle} lists ${companionNoun}. This is a follow-up to what you just finished — not your next workout block. Start now or later — skipping records nothing.`,
    };
}

export function resolveEmptyTemplateGuidance(canImportSession: boolean, canBuildSession: boolean): string {
    if (canImportSession && canBuildSession) {
        return 'No saved templates yet — start from a reviewed fixture, import JSON, or build one manually.';
    }
    if (canImportSession) {
        return 'No saved templates yet — start from a reviewed fixture or import JSON.';
    }
    if (canBuildSession) {
        return 'No saved templates yet — start from a reviewed fixture or build one manually.';
    }
    return 'No saved templates yet — start from a reviewed fixture, or import or build one from the Sessions screen.';
}

interface SessionRunnerProps {
    userId: string;
    /** A persisted M3 binding plus the exact snapshot-resolved definition to execute. */
    initialSession?: {
        definition: SessionDefinition;
        binding: SessionReferenceBinding;
        allowDuplicateCompleted?: boolean;
    };
    onInitialSessionHandled?: () => void;
    /** ADR-0055: the launch was refused because this session now belongs to another date. */
    onSessionMoved?: () => void;
    onImportSession?: () => void;
    onBuildSession?: (initialDefinition?: SessionDefinition) => void;
    onSessionStateChange?: (execution: SessionExecution | null) => void;
    onClose?: () => void;
    /** Chrome-only execution context. `'assessment'` tints the header and labels the
     * completion sheet with the AssessmentAttempt record; persistence is unchanged. */
    mode?: 'session' | 'assessment';
    /** Optional check-in override for tests/launch surfaces; otherwise loaded for today. */
    todayCheckIn?: DailySubjectiveCheckin | null;
    /** Optional flag items override for tests; otherwise loaded/evaluated for today. */
    flags?: readonly FlagStripItem[];
}

/**
 * Launch options for a persisted binding. The executed-definition choice is passed through
 * exactly as the launch recorded it; an absent choice stays absent (read as `unknown`).
 */
export function resolveInitialSessionStartOptions(initialSession: NonNullable<SessionRunnerProps['initialSession']>) {
    const { binding } = initialSession;
    return {
        occurrenceId: binding.occurrenceId,
        prescriptionHash: binding.prescriptionHash,
        executedDefinition: binding.executedDefinition,
        ...(binding.fitWorkoutFingerprint && binding.fitWorkoutFingerprintKind
            ? {
                fitWorkoutFingerprint: binding.fitWorkoutFingerprint,
                fitWorkoutFingerprintKind: binding.fitWorkoutFingerprintKind,
            }
            : {}),
        allowDuplicateCompleted: initialSession.allowDuplicateCompleted,
    };
}

export type CheckInLoadState = 'loading' | 'loaded' | 'unavailable';

/**
 * #1167 OQ2 launch gate shared by every SessionRunner start path. A recorded red flag
 * blocks every launch; an in-flight check-in read holds launches (never fails open);
 * an unreadable check-in allows a launch but must surface a notice.
 */
export function resolveRedFlagLaunchGate(options: {
    readonly todayCheckIn: DailySubjectiveCheckin | null | undefined;
    readonly loadedCheckIn: DailySubjectiveCheckin | null;
    readonly checkInLoad: CheckInLoadState;
    readonly hasUser: boolean;
}) {
    const fromProp = options.todayCheckIn !== undefined;
    const redFlagPaused = hasRecordedRedFlag(fromProp ? options.todayCheckIn ?? null : options.loadedCheckIn);
    const redFlagCheckPending = !fromProp && options.hasUser && options.checkInLoad === 'loading';
    const redFlagCheckUnavailable = !fromProp && options.checkInLoad === 'unavailable';
    const initialLaunch: 'wait' | 'drop' | 'start' = redFlagPaused ? 'drop' : redFlagCheckPending ? 'wait' : 'start';
    return {
        redFlagPaused,
        redFlagCheckPending,
        redFlagCheckUnavailable,
        launchBlocked: redFlagPaused || redFlagCheckPending,
        initialLaunch,
    };
}

/** Undefined means restore has not confirmed whether a saved workout exists. */
export function reportableSessionExecution({
    execution, isRestoring, resumeStatus,
}: Pick<ReturnType<typeof useSessionRunner>, 'execution' | 'isRestoring' | 'resumeStatus'>): SessionExecution | null | undefined {
    if (!execution && (isRestoring || resumeStatus === 'degraded')) return undefined;
    return execution;
}

export const SessionRunner: React.FC<SessionRunnerProps> = ({
    userId,
    initialSession,
    onInitialSessionHandled,
    onSessionMoved,
    onImportSession,
    onBuildSession,
    onSessionStateChange,
    onClose,
    mode = 'session',
    todayCheckIn,
    flags,
}) => {
    const runner = useSessionRunner(userId, AVAILABLE_FIXTURES);
    const [syncAnnouncement, setSyncAnnouncement] = useState<string | null>(() => nextSyncAnnouncement(null, runner.syncStatus));
    useEffect(() => {
        setSyncAnnouncement(previous => nextSyncAnnouncement(previous, runner.syncStatus));
    }, [runner.syncStatus]);
    // Re-read history once an execution in this runner finishes, so a companion session started
    // without a remount sees it -- not on every start or restore, which would refetch for nothing
    // and reset in-progress input when the prefill arrives (adjusting state during render).
    const finishedExecutionId = runner.execution && runner.execution.state !== 'in_progress'
        ? runner.execution.executionId
        : undefined;
    const [historyRefreshKey, setHistoryRefreshKey] = useState<string | undefined>(undefined);
    if (finishedExecutionId && finishedExecutionId !== historyRefreshKey) setHistoryRefreshKey(finishedExecutionId);
    const overload = useOverloadHistory(userId, OVERLOAD_HISTORY_WINDOW_DAYS, historyRefreshKey);
    const initialLaunchAttempted = useRef(false);
    const [showCompletionSheet, setShowCompletionSheet] = useState<boolean>(false);
    const [showAbandonConfirmation, setShowAbandonConfirmation] = useState<boolean>(false);
    const [completionError, setCompletionError] = useState<string | null>(null);
    const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
    const [correctingChoiceEntryId, setCorrectingChoiceEntryId] = useState<string | null>(null);
    const [editReps, setEditReps] = useState<string>('');
    const [editWeight, setEditWeight] = useState<string>('');
    const [editError, setEditError] = useState<string | null>(null);
    const [isFinishing, setIsFinishing] = useState(false);
    /** Synchronous single-flight guard: state alone lets two same-frame taps both start a terminal write. */
    const finishInFlightRef = useRef(false);
    const saveEditInFlightRef = useRef(false);
    const runnerRootRef = useRef<HTMLDivElement>(null);
    const [savedDefinitions, setSavedDefinitions] = useState<SessionDefinitionHeader[]>([]);
    const [savedDefinitionsError, setSavedDefinitionsError] = useState<string | null>(null);
    const [startingSavedDefinitionId, setStartingSavedDefinitionId] = useState<string | null>(null);
    const [previewDefinition, setPreviewDefinition] = useState<{
        definition: SessionDefinition;
        header?: SessionDefinitionHeader;
    } | null>(null);
    const [previewingSavedDefinitionId, setPreviewingSavedDefinitionId] = useState<string | null>(null);
    const [editingSavedDefinitionId, setEditingSavedDefinitionId] = useState<string | null>(null);
    const [updatingSavedDefinitionId, setUpdatingSavedDefinitionId] = useState<string | null>(null);
    const [showArchivedDefinitions, setShowArchivedDefinitions] = useState(false);
    const [loadedCheckIn, setLoadedCheckIn] = useState<DailySubjectiveCheckin | null>(null);
    // OQ2: red-flag pause must not fail open while today's check-in is still being read.
    // 'unavailable' (read failed / invalid) still allows a start but surfaces a notice.
    const [checkInLoad, setCheckInLoad] = useState<CheckInLoadState>('loading');
    const [capturedFlags, setCapturedFlags] = useState<readonly PersistedFlagEvaluation[]>([]);
    const [injuryConstraints, setInjuryConstraints] = useState<readonly InjuryConstraint[] | null>(null);
    const launchToday = getLocalDateString();

    useEffect(() => {
        let cancelled = false;
        if (!userId || runner.definition) return () => { cancelled = true; };
        Promise.all([
            todayCheckIn !== undefined
                ? Promise.resolve(null)
                : checkinService.getCheckinState(userId, launchToday).catch(() => null),
            flags !== undefined
                ? Promise.resolve(null)
                : flagEvaluationRepository.getInRangeState(userId, launchToday, launchToday).catch(() => null),
            flags !== undefined
                ? Promise.resolve(null)
                : trainingSettingsService.peekTrainingSettingsState(userId).catch(() => null),
        ]).then(([checkinState, flagState, settingsState]) => {
            if (cancelled) return;
            if (checkinState?.status === 'AVAILABLE') {
                setLoadedCheckIn(checkinState.data);
            }
            if (todayCheckIn === undefined) {
                setCheckInLoad(checkinState?.status === 'AVAILABLE' || checkinState?.status === 'MISSING' ? 'loaded' : 'unavailable');
            }
            if (flagState?.status === 'AVAILABLE') {
                setCapturedFlags(flagState.data);
            }
            if (settingsState?.status === 'AVAILABLE') {
                setInjuryConstraints(settingsState.data.injuries ?? null);
            }
        });
        return () => { cancelled = true; };
    }, [userId, launchToday, runner.definition, todayCheckIn, flags]);

    const effectiveCheckIn = todayCheckIn !== undefined ? todayCheckIn : loadedCheckIn;
    // Every start path (picker, preview, companion, App-level import/build launch) honours this.
    const { redFlagPaused, redFlagCheckUnavailable, launchBlocked, initialLaunch } = resolveRedFlagLaunchGate({
        todayCheckIn,
        loadedCheckIn,
        checkInLoad,
        hasUser: Boolean(userId),
    });
    // #495: session creation collapses to one "New session" entry. The chooser keeps all
    // four sources reachable (saved template, reviewed fixture, JSON import, manual build)
    // without presenting four parallel top-level actions. Import/build delegate to the
    // injected App-level authoring modes; template/fixture branches render inline below.
    type SessionCreationSource = 'template' | 'fixture';
    const [showCreationChooser, setShowCreationChooser] = useState(false);
    const [creationSource, setCreationSource] = useState<SessionCreationSource | null>(null);
    // M4.3: a companion is a separately executable session referenced from the one that just
    // finished (SessionDefinition.companionSessions), never an embedded block -- those already
    // render inline within the same execution. Starting one creates its own execution; it may
    // just as well be skipped. `finishedTitle` is only for the prompt's header copy.
    const [companionPrompt, setCompanionPrompt] = useState<{
        finishedTitle: string;
        finishedAt: number;
        companions: NonNullable<SessionDefinition['companionSessions']>;
    } | null>(null);
    const [startingCompanionId, setStartingCompanionId] = useState<string | null>(null);
    const [companionError, setCompanionError] = useState<string | null>(null);
    // Ticks the companion prompt's "available in N minutes" copy toward eligibility -- only
    // runs while the prompt is open, so it costs nothing the rest of the runner's lifetime.
    // Re-synced to Date.now() the instant the prompt opens (not just on the first interval
    // tick) -- otherwise this would hold whatever stale value it had from mount/the previous
    // prompt (e.g. from ~40 minutes into a completed session) for up to 15 seconds, making an
    // immediately-eligible companion appear falsely gated.
    const [companionPromptNow, setCompanionPromptNow] = useState(() => Date.now());
    useEffect(() => {
        if (!companionPrompt) return;
        setCompanionPromptNow(Date.now());
        const interval = setInterval(() => setCompanionPromptNow(Date.now()), 15_000);
        return () => clearInterval(interval);
    }, [companionPrompt]);
    const [soundMuted, setSoundMuted] = useState<boolean>(() => !isSoundEnabled());
    const [showSwapModal, setShowSwapModal] = useState<boolean>(false);
    const [showAddExerciseModal, setShowAddExerciseModal] = useState<boolean>(false);
    const [dropTargetStepId, setDropTargetStepId] = useState<string | null>(null);
    // dataTransfer contents are unreadable during dragover, so the dragged id is kept here to
    // offer only drops the block rules allow.
    const [draggingStepId, setDraggingStepId] = useState<string | null>(null);
    const [moveNotice, setMoveNotice] = useState<string>('');
    const [showSaveTemplateModal, setShowSaveTemplateModal] = useState<boolean>(false);
    const [customTemplateTitle, setCustomTemplateTitle] = useState<string>('');
    const [saveTemplateSuccess, setSaveTemplateSuccess] = useState<string | null>(null);
    const [saveTemplateError, setSaveTemplateError] = useState<string | null>(null);
    const [isSavingTemplate, setIsSavingTemplate] = useState<boolean>(false);
    const saveTemplatePanelRef = useRef<HTMLDivElement>(null);
    useOverlayDialog(
        showSaveTemplateModal,
        saveTemplatePanelRef,
        isSavingTemplate || saveTemplateSuccess ? undefined : () => setShowSaveTemplateModal(false),
        'input',
    );
    const [pendingAdvance, setPendingAdvance] = useState<{
        /** By id, not position: the athlete may reorder steps while the write is in flight. */
        stepId: string;
        entryCountBefore: number;
    } | null>(null);
    const activeHeadingRef = useRef<HTMLHeadingElement>(null);
    const [focusNextStep, setFocusNextStep] = useState(false);

    const activeExerciseIdentity = useMemo((): ExerciseIdentity | null => {
        if (!runner.activeStep?.exerciseRef) return null;
        if (runner.activeStep.exerciseRef.kind === 'catalog') {
            return { exerciseId: runner.activeStep.exerciseRef.exerciseId };
        }
        if (runner.activeStep.exerciseRef.kind === 'unresolved_free_text') {
            return { exerciseId: null, freeTextName: runner.activeStep.exerciseRef.name };
        }
        return null;
    }, [runner.activeStep]);

    const { select: selectOverload } = overload;
    useEffect(() => {
        selectOverload(activeExerciseIdentity);
    }, [activeExerciseIdentity, selectOverload]);

    // #726: the displayed line and the weight prefill have separate gates (`overloadHistory.ts`).
    const lastTime = useMemo(
        () => resolveRunnerLastTime(overload, activeExerciseIdentity, runner.execution?.executionId),
        [overload, activeExerciseIdentity, runner.execution?.executionId],
    );
    const pastSummary = useMemo(
        () => resolveRunnerPrefillSet(overload, activeExerciseIdentity, runner.execution?.executionId),
        [overload, activeExerciseIdentity, runner.execution?.executionId],
    );

    const activeStep = runner.activeStep;
    const entries = runner.entries;

    // All logged entries for the active step, including recorded choice answers -- this is
    // the athlete-facing "Performed for this step" list/count below.
    const activeStepEntries = useMemo(() => {
        if (!activeStep) return [];
        return entries.filter(e => e.stepId === activeStep.id);
    }, [activeStep, entries]);

    // Choice answers carry no weight/reps/duration, so they must never be picked as the
    // "latest" set a suggestion is derived from.
    // Defaults come from the current exercise only: after a swap, the replaced exercise's load or
    // duration must not prefill the replacement. "Performed for this step" still lists everything.
    const activeStepWorkEntries = useMemo(
        () => activeStepEntries.filter(e => e.payload.kind !== 'choice'
            && (!e.exerciseRef || !activeStep?.exerciseRef || sameExerciseRef(e.exerciseRef, activeStep.exerciseRef))),
        [activeStepEntries, activeStep],
    );

    const latestActiveEntry = activeStepWorkEntries.length > 0 ? activeStepWorkEntries[activeStepWorkEntries.length - 1] : null;

    const suggestedWeightKg = useMemo(() => {
        if (!activeStep) return undefined;
        const latestWeightKg = latestActiveEntry?.payload.kind === 'repetition'
            ? latestActiveEntry.payload.weightKg
            : undefined;
        const historicalWeightKg = pastSummary?.weightKg ?? undefined;
        return resolveRepetitionWeightSuggestion(activeStep, latestWeightKg, historicalWeightKg);
    }, [activeStep, latestActiveEntry, pastSummary]);

    const suggestedReps = useMemo(() => {
        if (!activeStep) return undefined;
        if (latestActiveEntry?.payload.kind === 'repetition') {
            return latestActiveEntry.payload.reps;
        }
        if (activeStep.dose?.kind === 'repetition') {
            return typeof activeStep.dose.reps === 'number' ? activeStep.dose.reps : activeStep.dose.reps.min;
        }
        return undefined;
    }, [activeStep, latestActiveEntry]);

    const suggestedLoadKg = useMemo(() => {
        if (!activeStep) return undefined;
        if ((latestActiveEntry?.payload.kind === 'duration' || latestActiveEntry?.payload.kind === 'distance')
            && latestActiveEntry.payload.loadKg !== undefined) {
            return latestActiveEntry.payload.loadKg;
        }
        // A prescribed fixed mass (e.g. "2 x 24 kg" carry) prefills the load field; ranges use the floor.
        if (activeStep.load?.kind === 'mass') {
            return typeof activeStep.load.kg === 'number' ? activeStep.load.kg : activeStep.load.kg.min;
        }
        return undefined;
    }, [activeStep, latestActiveEntry]);

    const suggestedSeconds = useMemo(() => {
        if (!activeStep) return undefined;
        if (latestActiveEntry?.payload.kind === 'duration') {
            return latestActiveEntry.payload.seconds;
        }
        if (activeStep.dose?.kind === 'duration') {
            return typeof activeStep.dose.seconds === 'number' ? activeStep.dose.seconds : (typeof activeStep.dose.seconds === 'object' ? activeStep.dose.seconds.min : 30);
        }
        return undefined;
    }, [activeStep, latestActiveEntry]);

    const reportableExecution = reportableSessionExecution(runner);
    useEffect(() => {
        if (reportableExecution !== undefined) onSessionStateChange?.(reportableExecution);
    }, [onSessionStateChange, reportableExecution]);

    useEffect(() => {
        initialLaunchAttempted.current = false;
    }, [initialSession?.binding.prescriptionHash]);

    const refreshSavedDefinitions = useCallback(async () => {
        try {
            const result = await sessionDefinitionService.listDefinitionHeaders(userId);
            if (result.status === 'AVAILABLE') {
                setSavedDefinitions(result.data);
                setSavedDefinitionsError(null);
            } else if (result.status === 'UNAVAILABLE') {
                setSavedDefinitionsError('Saved sessions are temporarily unavailable.');
            } else if (result.status === 'INVALID') {
                setSavedDefinitionsError('A saved session has invalid data and cannot be listed.');
            }
        } catch {
            setSavedDefinitionsError('Could not load saved sessions.');
        }
    }, [userId]);

    useEffect(() => { void refreshSavedDefinitions(); }, [refreshSavedDefinitions]);

    useEffect(() => {
        if (!initialSession || runner.isRestoring || initialLaunchAttempted.current) return;
        if (runner.execution) return;
        if (initialLaunch === 'wait') return;
        initialLaunchAttempted.current = true;
        if (initialLaunch === 'drop') {
            // OQ2: no Start for any session while a red flag is recorded. Drop the launch;
            // the picker renders the clinical-evaluation alert instead.
            onInitialSessionHandled?.();
            return;
        }
        runner.startSession(initialSession.definition, initialSession.binding.sessionSource, resolveInitialSessionStartOptions(initialSession))
            .then(() => onInitialSessionHandled?.()).catch((error: unknown) => {
            if (error instanceof SessionMovedError) {
                // Retrying cannot succeed: the plan has to be reloaded first.
                onInitialSessionHandled?.();
                onSessionMoved?.();
                return;
            }
            initialLaunchAttempted.current = false;
        });
    }, [initialSession, onInitialSessionHandled, onSessionMoved, runner, initialLaunch]);

    const startSavedDefinition = async (header: SessionDefinitionHeader) => {
        if (launchBlocked) return;
        const archivedError = archivedSavedDefinitionError(header, 'This template');
        if (archivedError) {
            setSavedDefinitionsError(archivedError);
            return;
        }
        setStartingSavedDefinitionId(header.definitionId);
        setSavedDefinitionsError(null);
        try {
            const result = await sessionDefinitionService.getDefinitionRevision(userId, header.definitionId, header.latestRevision);
            if (result.status !== 'AVAILABLE') {
                throw new Error(result.status === 'MISSING' ? 'The latest saved revision is missing.' : 'The saved session cannot be read safely.');
            }
            const launch = await prepareUnplannedSessionLaunch(userId, result.data);
            await runner.startSession(launch.definition, launch.binding.sessionSource, {
                occurrenceId: launch.binding.occurrenceId,
                prescriptionHash: launch.binding.prescriptionHash,
            });
        } catch (error) {
            setSavedDefinitionsError(error instanceof Error ? error.message : 'Could not start the saved session.');
        } finally {
            setStartingSavedDefinitionId(null);
        }
    };

    const previewSavedDefinition = async (header: SessionDefinitionHeader) => {
        setPreviewingSavedDefinitionId(header.definitionId);
        setSavedDefinitionsError(null);
        try {
            const result = await sessionDefinitionService.getDefinitionRevision(userId, header.definitionId, header.latestRevision);
            if (result.status !== 'AVAILABLE') {
                throw new Error(result.status === 'MISSING' ? 'The latest saved revision is missing.' : 'The saved session cannot be read safely.');
            }
            setPreviewDefinition({ definition: result.data, header });
        } catch (error) {
            setSavedDefinitionsError(error instanceof Error ? error.message : 'Could not preview the saved session.');
        } finally {
            setPreviewingSavedDefinitionId(null);
        }
    };

    const editSavedDefinition = async (header: SessionDefinitionHeader, duplicate: boolean) => {
        if (!onBuildSession) return;
        setEditingSavedDefinitionId(header.definitionId);
        setSavedDefinitionsError(null);
        try {
            const result = await sessionDefinitionService.getDefinitionRevision(userId, header.definitionId, header.latestRevision);
            if (result.status !== 'AVAILABLE') {
                throw new Error(result.status === 'MISSING' ? 'The latest saved revision is missing.' : 'The saved template cannot be read safely.');
            }
            onBuildSession(duplicate
                ? {
                    ...result.data,
                    id: `custom-session-${crypto.randomUUID()}`,
                    revision: 1,
                    title: `${result.data.title} copy`,
                }
                : { ...result.data, revision: result.data.revision + 1 });
        } catch (error) {
            setSavedDefinitionsError(error instanceof Error ? error.message : 'Could not open the saved template.');
        } finally {
            setEditingSavedDefinitionId(null);
        }
    };

    // ⚡ Bolt: Memoize filtered active/archived templates to prevent O(N) operations on every timer tick
    const activeSavedDefinitions = useMemo(() => savedDefinitions.filter(header => header.status === 'active'), [savedDefinitions]);
    const archivedSavedDefinitions = useMemo(() => savedDefinitions.filter(header => header.status === 'archived'), [savedDefinitions]);

    const setSavedDefinitionArchived = async (header: SessionDefinitionHeader, archived: boolean) => {
        setUpdatingSavedDefinitionId(header.definitionId);
        setSavedDefinitionsError(null);
        try {
            await sessionDefinitionService.setDefinitionArchived(userId, header.definitionId, archived);
            await refreshSavedDefinitions();
        } catch (error) {
            setSavedDefinitionsError(error instanceof Error ? error.message : 'Could not update the saved template.');
        } finally {
            setUpdatingSavedDefinitionId(null);
        }
    };

    /** Resolves a companion's `definitionRef` the same two ways the fixture/saved-session
     * pickers above already resolve a startable definition -- a known reviewed fixture
     * (covers the M0.2 corpus's recovery-spin companion) or one of the athlete's own saved
     * manual definitions -- and starts it as its own independent, no-selection-authority
     * execution (D-MAUTH `unplanned_log`), exactly like starting any other unplanned session. */
    const startCompanion = async (companion: NonNullable<SessionDefinition['companionSessions']>[number]) => {
        if (launchBlocked) return;
        if (companionPrompt && !isCompanionEligibleNow(companion, companionPrompt.finishedAt, companionPromptNow)) {
            setCompanionError(`"${companion.definitionRef}" isn't available yet -- it opens ${companion.notEarlierThanMinutesAfter} minutes after the primary session finished.`);
            return;
        }
        setStartingCompanionId(companion.id);
        setCompanionError(null);
        try {
            const fixture = AVAILABLE_FIXTURES.find(candidate => candidate.id === companion.definitionRef);
            if (fixture) {
                await runner.startFixtureSession(fixture);
                setCompanionPrompt(null);
                return;
            }
            const header = savedDefinitions.find(candidate => candidate.definitionId === companion.definitionRef);
            if (header) {
                const archivedError = archivedSavedDefinitionError(header, `"${companion.definitionRef}"`);
                if (archivedError) throw new Error(archivedError);
                const result = await sessionDefinitionService.getDefinitionRevision(userId, header.definitionId, header.latestRevision);
                if (result.status !== 'AVAILABLE') throw new Error('The companion session cannot be read safely.');
                const launch = await prepareUnplannedSessionLaunch(userId, result.data);
                await runner.startSession(launch.definition, launch.binding.sessionSource, {
                    occurrenceId: launch.binding.occurrenceId,
                    prescriptionHash: launch.binding.prescriptionHash,
                });
                setCompanionPrompt(null);
                return;
            }
            throw new Error(`Could not find "${companion.definitionRef}" among reviewed fixtures or your saved sessions.`);
        } catch (error) {
            setCompanionError(error instanceof Error ? error.message : 'Could not start the companion session.');
        } finally {
            setStartingCompanionId(null);
        }
    };

    const handleEntrySubmit = async (payload: SessionEntryPayload, side?: 'left' | 'right') => {
        if (!runner.definition || !runner.activeBlock || !runner.activeStep) return;

        const stepId = runner.activeStep.id;
        const entryCountBefore = runner.entries.length;
        await runner.logEntry(payload, side);
        setPendingAdvance({ stepId, entryCountBefore });
    };

    const selectStepAndFocus = (blockIndex: number, stepIndex: number) => {
        if (runner.activeBlockIndex === blockIndex && runner.activeStepIndex === stepIndex) return;
        setFocusNextStep(true);
        runner.selectStep(blockIndex, stepIndex);
    };

    useEffect(() => {
        if (!pendingAdvance || !runner.definition || runner.entries.length <= pendingAdvance.entryCountBefore) return;
        setPendingAdvance(null);
        // Still on the step that was logged (wherever a reorder has since put it)?
        const blockIndex = runner.activeBlockIndex;
        const stepIndex = runner.activeStepIndex;
        const block = runner.definition.blocks[blockIndex];
        const step = block?.steps[stepIndex];
        if (!step || step.id !== pendingAdvance.stepId || isAddedExercisesBlock(block) || isAddedStep(step)) return;
        const before = completedPrescribedSets(step, runner.entries.slice(0, pendingAdvance.entryCountBefore));
        const after = completedPrescribedSets(step, runner.entries);
        if (after <= before) return;
        const next = resolveNextDueStep(runner.definition, runner.entries, blockIndex, stepIndex);
        if (next) {
            if (next.blockIndex !== blockIndex || next.stepIndex !== stepIndex) {
                setFocusNextStep(true);
                runner.selectStep(next.blockIndex, next.stepIndex);
            }
        } else {
            setShowCompletionSheet(true);
        }
    }, [pendingAdvance, runner]);

    useEffect(() => {
        if (!focusNextStep) return;
        setFocusNextStep(false);
        if (showSwapModal || showAddExerciseModal || showCompletionSheet || showSaveTemplateModal) return;
        activeHeadingRef.current?.focus();
        activeHeadingRef.current?.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }, [focusNextStep, runner.activeBlockIndex, runner.activeStepIndex, showAddExerciseModal, showCompletionSheet, showSaveTemplateModal, showSwapModal]);

    // A choice-driven end_session (D-MCHOICE) routes straight to the completion sheet
    // rather than requiring the athlete to step through every now-optional block.
    useEffect(() => {
        if (runner.sessionEnded) setShowCompletionSheet(true);
    }, [runner.sessionEnded]);

    const definition = runner.definition;
    const activeBlock = runner.activeBlock;

    // ⚡ Bolt: Memoize AST comparison, choice lookups, step summaries, and group progress before early returns
    const comparison = useMemo(
        () => (definition ? comparePlannedVsPerformed(definition, entries) : null),
        [definition, entries],
    );

    const effectiveChoiceEntries = useMemo(() => resolveEffectiveChoiceEntries(entries), [entries]);
    const effectiveChoiceEntryIds = useMemo(
        () => new Set(effectiveChoiceEntries.map(entry => entry.id)),
        [effectiveChoiceEntries],
    );
    const answeredChoiceIds = useMemo(
        () => new Set(effectiveChoiceEntries.map(entry => entry.payload.choiceId)),
        [effectiveChoiceEntries],
    );

    // The choice due at the active step is authored and not yet answered. Other step
    // controls stay blocked until it is resolved, so a prescribed step never changes
    // without a recorded athlete action (D-MCHOICE).
    const dueChoice = useMemo(
        () => activeStep && activeBlock
            ? (activeBlock.optionSets ?? []).find(choice => choice.appliesAtStepId === activeStep.id && !answeredChoiceIds.has(choice.id)) ?? null
            : null,
        [activeStep, activeBlock, answeredChoiceIds],
    );

    const stepSummaries: SessionStepSummary[] = useMemo(
        () => (comparison
            ? comparison.stepComparisons.map((sc, idx) => ({
                exerciseIndex: idx,
                exerciseId: null,
                displayName: sc.stepTitle,
                isPlanned: true,
                optional: sc.isOptional,
                targetSets: sc.targetSets,
                targetReps: null,
                targetGauge: null,
                loggedSetsCount: sc.completedSets,
                isComplete: sc.isComplete,
            }))
            : []),
        [comparison],
    );

    const stepCompletedCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const block of definition?.blocks ?? []) {
            for (const step of block.steps) counts.set(step.id, completedPrescribedSets(step, entries));
        }
        return counts;
    }, [definition, entries]);
    // Same pairing as the step summaries: a left/right hold or carry pair is one set.
    const completedSetTotal = useMemo(
        () => [...stepCompletedCounts.values()].reduce((sum, count) => sum + count, 0),
        [stepCompletedCounts],
    );

    // The advisory rest banner follows the next actually due work rather than authored list order.
    const restNextStep = useMemo(
        () => definition
            ? resolveRestPreviewStep(definition, entries, runner.activeBlockIndex, runner.activeStepIndex)
            : null,
        [definition, entries, runner.activeBlockIndex, runner.activeStepIndex],
    );

    // If no active session, show fixture picker to start an unplanned session
    if (runner.isRestoring) {
        return <div className="session-runner-container no-active"><p>Restoring an active session…</p></div>;
    }

    if (runner.resumeStatus === 'degraded') {
        return (
            <div className="session-runner-container no-active" data-recovery-reason={runner.resumeDegradedReason ?? undefined}>
                <h2>Session recovery needs attention</h2>
                <p role="alert">Your session could not be fully restored. Logging and new starts are paused to protect your diary.</p>
                <p>{runner.entries.length} saved entr{runner.entries.length === 1 ? 'y' : 'ies'} remain available.</p>
                <button type="button" className="start-fixture-btn" onClick={() => window.location.reload()}>Retry recovery</button>
            </div>
        );
    }

    if (!definition || !comparison || !runner.execution || runner.execution.state !== 'in_progress') {
        // M4.3: offered once, right after the primary session finishes (completed or
        // abandoned) -- never concurrently with it. Starting a companion creates its own
        // execution and takes over this same "active session" view normally; skipping just
        // dismisses the prompt. Takes priority over the ordinary picker below.
        if (companionPrompt) {
            const companionCopy = resolveCompanionPromptCopy(companionPrompt.finishedTitle, companionPrompt.companions.length);
            return (
                <div className="session-runner-container no-active">
                    <header className="session-runner-header">
                        <h2>{companionCopy.heading}</h2>
                        <p className="session-runner-subtitle">
                            {companionCopy.subheading}
                        </p>
                    </header>
                    {companionError && <p className="session-runner-error" role="alert">{companionError}</p>}
                    <div className="fixture-grid">
                        {companionPrompt.companions.map(companion => {
                            const eligible = isCompanionEligibleNow(companion, companionPrompt.finishedAt, companionPromptNow);
                            const minutesRemaining = eligible ? 0 : Math.ceil((companionPrompt.finishedAt + (companion.notEarlierThanMinutesAfter ?? 0) * 60_000 - companionPromptNow) / 60_000);
                            return (
                                <div key={companion.id} className="fixture-card">
                                    <div className="fixture-info">
                                        <span className="fixture-intent-badge">{companion.relation.replaceAll('_', ' ')}{companion.optional ? ' · optional' : ''}</span>
                                        <h3 className="fixture-title">{companion.definitionRef}</h3>
                                        {companion.note && <p className="fixture-summary">{companion.note}</p>}
                                        {!eligible && <p className="fixture-summary">Available in {minutesRemaining} minute{minutesRemaining === 1 ? '' : 's'}.</p>}
                                    </div>
                                    <button
                                        type="button"
                                        className="start-fixture-btn"
                                        disabled={startingCompanionId !== null || !eligible || launchBlocked}
                                        onClick={() => startCompanion(companion)}
                                    >
                                        {startingCompanionId === companion.id ? 'Starting…' : eligible ? 'Start companion →' : 'Not yet available'}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    <div className="session-authoring-actions">
                        <button type="button" className="start-fixture-btn secondary-authoring-btn" onClick={() => { setCompanionPrompt(null); onClose?.(); }}>
                            Not now
                        </button>
                    </div>
                </div>
            );
        }
        if (runner.execution?.state === 'in_progress') {
            return (
                <div className="session-runner-container no-active">
                    <h2>Active session needs its stored prescription</h2>
                    <p>Return Home, then reopen the session that started it so the exact snapshot can be restored. Starting another session is disabled.</p>
                    {onClose && (
                        <div className="session-authoring-actions">
                            <button type="button" className="start-fixture-btn secondary-authoring-btn" onClick={onClose}>
                                ← Back to {SCREEN_LABELS.home}
                            </button>
                        </div>
                    )}
                </div>
            );
        }
        const launchFlagItems: readonly FlagStripItem[] = flags ?? resolveTodayFlagStripItems({
            capturedFlags,
            ...(previewDefinition ? {
                sessionEvaluations: [{
                    sessionRef: previewDefinition.header
                        ? `saved:${previewDefinition.header.definitionId}`
                        : `fixture:${previewDefinition.definition.id}`,
                    sessionTitle: previewDefinition.definition.title,
                    evaluation: evaluateInjuryConstraintTouchesSession(
                        injuryConstraints,
                        launchToday,
                        previewDefinition.definition,
                    ),
                }],
            } : {}),
            fallbackIllnessRisk: effectiveCheckIn ? evaluateIllnessRiskSymptom(effectiveCheckIn) : null,
        });

        return (
            <div className="session-runner-container no-active">
                {redFlagPaused && (
                    <div className="session-runner-redflag-pause" role="alert">
                        <strong>Training paused for clinical evaluation</strong>
                        Today&apos;s check-in recorded a clinical red-flag symptom. Seek clinical evaluation before starting a session.
                    </div>
                )}
                {redFlagCheckUnavailable && (
                    <p className="session-runner-redflag-unavailable" role="status">
                        Today&apos;s check-in could not be read, so red-flag symptoms could not be confirmed. If you have any, seek clinical evaluation before starting a session.
                    </p>
                )}
                {previewDefinition ? (
                    <section className="session-definition-preview-screen" aria-labelledby="session-definition-preview-title">
                        <button type="button" className="preview-back-button" onClick={() => setPreviewDefinition(null)}>
                            ← All {SCREEN_LABELS.sessions}
                        </button>
                        <h2 id="session-definition-preview-title" className="sr-only">Session preview</h2>
                        <FlagStrip flags={launchFlagItems} />
                        <SessionDefinitionPreview
                            definition={previewDefinition.definition}
                            onStart={launchBlocked ? undefined : () => {
                                if (previewDefinition.header) {
                                    void startSavedDefinition(previewDefinition.header);
                                } else {
                                    void runner.startFixtureSession(previewDefinition.definition);
                                }
                            }}
                        />
                    </section>
                ) : <>
                <header className="session-runner-header">
                    <h2>🚀 Start a Structured Session</h2>
                    <p className="session-runner-subtitle">Start a reviewed session, or make one that is stored and validated before execution.</p>
                    {creationSource === null ? (
                        showCreationChooser ? (
                            <div className="session-authoring-actions" role="group" aria-label="New session source">
                                <button type="button" className="start-fixture-btn" onClick={() => setCreationSource('template')}>From template</button>
                                <button type="button" className="start-fixture-btn secondary-authoring-btn" onClick={() => setCreationSource('fixture')}>From fixture</button>
                                {onImportSession && <button type="button" className="start-fixture-btn" onClick={onImportSession}>Import JSON</button>}
                                {onBuildSession && <button type="button" className="start-fixture-btn secondary-authoring-btn" onClick={() => onBuildSession()}>Build manually</button>}
                            </div>
                        ) : (
                            <div className="session-authoring-actions">
                                <button type="button" className="start-fixture-btn" onClick={() => setShowCreationChooser(true)}>＋ New session</button>
                            </div>
                        )
                    ) : (
                        <div className="session-authoring-actions">
                            <button type="button" className="preview-back-button" onClick={() => { setCreationSource(null); setShowCreationChooser(true); }}>
                                ← New session
                            </button>
                        </div>
                    )}
                </header>
                <FlagStrip flags={launchFlagItems} />
                {savedDefinitionsError && <p className="session-runner-error" role="alert">{savedDefinitionsError}</p>}
                {creationSource === 'template' && activeSavedDefinitions.length === 0 && archivedSavedDefinitions.length === 0 && !savedDefinitionsError && (
                    <p className="session-runner-subtitle">
                        {resolveEmptyTemplateGuidance(Boolean(onImportSession), Boolean(onBuildSession))}
                    </p>
                )}
                {creationSource === 'template' && activeSavedDefinitions.length > 0 && <section className="saved-session-library" aria-labelledby="saved-session-library-title">
                    <h3 id="saved-session-library-title">Your custom templates</h3>
                    <div className="fixture-grid">
                        {activeSavedDefinitions.map(header => <div key={header.definitionId} className="fixture-card">
                            <div className="fixture-info">
                                <span className="fixture-intent-badge">custom · rev {header.latestRevision}</span>
                                <h3 className="fixture-title">{header.title}</h3>
                                {header.dominantModality && <p className="fixture-summary">{header.dominantModality}</p>}
                            </div>
                            <div className="fixture-card-actions">
                                <button
                                    type="button"
                                    className="preview-fixture-btn"
                                    disabled={previewingSavedDefinitionId !== null}
                                    onClick={() => { void previewSavedDefinition(header); }}
                                >
                                    {previewingSavedDefinitionId === header.definitionId ? 'Loading…' : 'Preview'}
                                </button>
                                {!launchBlocked && (
                                    <button type="button" className="start-fixture-btn" disabled={startingSavedDefinitionId !== null} onClick={() => { void startSavedDefinition(header); }}>
                                        {startingSavedDefinitionId === header.definitionId ? 'Starting…' : 'Start session'}
                                    </button>
                                )}
                                {onBuildSession && <button type="button" className="preview-fixture-btn" disabled={editingSavedDefinitionId !== null} onClick={() => { void editSavedDefinition(header, false); }}>
                                    {editingSavedDefinitionId === header.definitionId ? 'Loading…' : 'Edit'}
                                </button>}
                                {onBuildSession && <button type="button" className="preview-fixture-btn" disabled={editingSavedDefinitionId !== null} onClick={() => { void editSavedDefinition(header, true); }}>
                                    Duplicate
                                </button>}
                                <button type="button" className="preview-fixture-btn" disabled={updatingSavedDefinitionId !== null} onClick={() => { void setSavedDefinitionArchived(header, true); }}>
                                    {updatingSavedDefinitionId === header.definitionId ? 'Updating…' : 'Archive'}
                                </button>
                            </div>
                        </div>)}
                    </div>
                </section>}
                {creationSource === 'template' && archivedSavedDefinitions.length > 0 && <section className="saved-session-library" aria-labelledby="archived-session-library-title">
                    <button type="button" className="preview-back-button" onClick={() => setShowArchivedDefinitions(current => !current)}>
                        {showArchivedDefinitions ? 'Hide archived templates' : `Show archived templates (${archivedSavedDefinitions.length})`}
                    </button>
                    {showArchivedDefinitions && <div className="fixture-grid">
                        {archivedSavedDefinitions.map(header => <div key={header.definitionId} className="fixture-card">
                            <div className="fixture-info">
                                <span className="fixture-intent-badge">archived · rev {header.latestRevision}</span>
                                <h3 className="fixture-title">{header.title}</h3>
                            </div>
                            <div className="fixture-card-actions">
                                <button type="button" className="preview-fixture-btn" disabled={previewingSavedDefinitionId !== null} onClick={() => { void previewSavedDefinition(header); }}>
                                    {previewingSavedDefinitionId === header.definitionId ? 'Loading…' : 'Preview'}
                                </button>
                                <button type="button" className="start-fixture-btn" disabled={updatingSavedDefinitionId !== null} onClick={() => { void setSavedDefinitionArchived(header, false); }}>
                                    {updatingSavedDefinitionId === header.definitionId ? 'Updating…' : 'Restore'}
                                </button>
                            </div>
                        </div>)}
                    </div>}
                </section>}
                {creationSource === 'fixture' && <div className="fixture-grid">
                    {AVAILABLE_FIXTURES.map(fixture => (
                        <div key={fixture.id} className="fixture-card">
                            <div className="fixture-info">
                                <span className="fixture-intent-badge">{fixture.intent}</span>
                                <h3 className="fixture-title">{fixture.title}</h3>
                                <p className="fixture-summary">{fixture.summary || `${fixture.blocks.length} blocks`}</p>
                            </div>
                            <div className="fixture-card-actions">
                                <button type="button" className="preview-fixture-btn" onClick={() => setPreviewDefinition({ definition: fixture })}>
                                    Preview
                                </button>
                                {!launchBlocked && (
                                    <button
                                        type="button"
                                        className="start-fixture-btn"
                                        onClick={() => { void runner.startFixtureSession(fixture); }}
                                    >
                                        Start Session →
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>}
                </>}
            </div>
        );
    }

    const findChoiceForEntry = (entry: SessionEntry) => {
        if (entry.payload.kind !== 'choice') return null;
        const choiceId = entry.payload.choiceId;
        for (const block of definition.blocks) {
            const choice = block.optionSets?.find(candidate => candidate.id === choiceId);
            if (choice) return choice;
        }
        return null;
    };

    const describeChoiceEntry = (entry: SessionEntry): string => {
        if (entry.payload.kind !== 'choice') return '';
        const optionId = entry.payload.optionId;
        const choice = findChoiceForEntry(entry);
        return choice?.options.find(option => option.id === optionId)?.label ?? optionId;
    };

    const formatTime = (totalSec: number) => {
        const m = Math.floor(totalSec / 60);
        const s = totalSec % 60;
        return `${m}:${s < 10 ? '0' : ''}${s}`;
    };

    const handleStartEdit = (entry: SessionEntry) => {
        setEditError(null);
        setEditingEntryId(entry.id);
        if (entry.payload.kind === 'repetition') {
            setEditReps(String(entry.payload.reps));
            setEditWeight(entry.payload.weightKg !== undefined ? String(entry.payload.weightKg) : '');
        }
    };

    const handleSaveEdit = (entryId: string) => runExclusive(saveEditInFlightRef, async () => {
        const result = await runner.correctSet(entryId, { reps: editReps, weightKg: editWeight });
        if (!result.ok) {
            // Never silently coerce an invalid value or hide a rejected write: keep the editor open and say why.
            setEditError(result.reason);
            return;
        }
        setEditError(null);
        setEditingEntryId(null);
    });

    /** The banner unmounts on Undo, so hand focus to the primary Log control (ui-ux 3.2). */
    const moveFocusAfterUndo = () => {
        const log = runnerRootRef.current?.querySelector<HTMLButtonElement>('.log-set-btn');
        // The Log control can be disabled mid-submit; the step heading is always present and focusable.
        (log && !log.disabled ? log : activeHeadingRef.current)?.focus();
    };
    const handleUndoLoggedSet = () => {
        void runner.undoLoggedSet().then(performed => { if (performed) moveFocusAfterUndo(); });
    };
    const handleRestoreRemoved = () => {
        void runner.undo().then(performed => { if (performed) moveFocusAfterUndo(); });
    };
    const loggedUndoStepTitle = (() => {
        const entry = runner.undoableLoggedEntry;
        if (!entry) return undefined;
        const step = (runner.definition?.blocks ?? []).flatMap(block => block.steps).find(candidate => candidate.id === entry.stepId);
        return step ? stepName(step) : undefined;
    })();

    const handleSaveCustomTemplate = async () => {
        if (!definition) return;
        setIsSavingTemplate(true);
        setSaveTemplateError(null);
        setSaveTemplateSuccess(null);
        try {
            const title = customTemplateTitle.trim() || `${definition.title} (Custom)`;
            await runner.saveAsNewTemplate(title);
            await refreshSavedDefinitions();
            setSaveTemplateSuccess(`Saved as template "${title}"!`);
            setTimeout(() => {
                setShowSaveTemplateModal(false);
                setSaveTemplateSuccess(null);
            }, 1600);
        } catch (error) {
            setSaveTemplateError(error instanceof Error ? error.message : 'Could not save custom template.');
        } finally {
            setIsSavingTemplate(false);
        }
    };

    // Shared by onComplete/onAbandon below: both run a runner transition, close the sheet on
    // success, offer a companion (or close the runner) exactly the same way, and surface the
    // same kind of retryable error on failure -- only the action and its error copy differ.
    const finishSession = async (action: () => Promise<void>, errorMessage: string) => {
        // Captured before the runner action clears runner.definition, so the companion prompt
        // (if any) still knows what just finished and what it separately unlocks.
        const finishedTitle = definition.title;
        const companions = definition.companionSessions;
        await runExclusive(finishInFlightRef, async () => {
            setIsFinishing(true);
            try {
                await action();
                setShowCompletionSheet(false);
                setShowAbandonConfirmation(false);
                setCompletionError(null);
                // A skipped/abandoned primary session still leaves an independently executable
                // companion (e.g. the recovery spin) worth offering -- it is never gated on the
                // primary's own completion.
                if (companions && companions.length > 0) {
                    setCompanionPrompt({ finishedTitle, finishedAt: Date.now(), companions });
                } else if (onClose && mode !== 'assessment') {
                    onClose();
                }
            } catch {
                setCompletionError(errorMessage);
            } finally {
                setIsFinishing(false);
            }
        });
    };

    const inputProfile = activeStep ? resolveStepInputProfile(activeStep) : 'repetition_mass';
    // Single-pointer alternative to dragging a step pill (WCAG 2.2 SC 2.5.7).
    const moveEarlier = activeStep ? adjacentStepMove(definition.blocks, activeStep.id, 'earlier') : null;
    const moveLater = activeStep ? adjacentStepMove(definition.blocks, activeStep.id, 'later') : null;
    const activeEffort = activeStep ? formatEffort(activeStep) : null;

    return (
        <div ref={runnerRootRef} className={`session-runner-container${mode === 'assessment' ? ' runner-mode-assessment' : ''}`}>
            {/* Top Bar */}
            <div className="session-top-bar">
                <div className="session-header-left">
                    <span className="intent-tag">{definition.intent}</span>
                    {mode === 'assessment' && <span className="mode-tag mode-tag-assessment">Locked assessment</span>}
                    <h2 className="session-title-text">{definition.title}</h2>
                    {definition.summary && <p className="session-summary-text">{definition.summary}</p>}
                </div>
                <div className="session-header-right">
                    <button
                        type="button"
                        className="sound-toggle-btn"
                        onClick={() => {
                            const next = !soundMuted;
                            setSoundMuted(next);
                            setSoundEnabled(!next);
                        }}
                        title={soundMuted ? 'Sound muted (click to unmute)' : 'Sound enabled (click to mute)'}
                        aria-label={soundMuted ? 'Unmute sound' : 'Mute sound'}
                    >
                        {soundMuted ? '🔇' : '🔊'}
                    </button>
                    <span className="session-timer">⏱️ {formatTime(runner.elapsedSeconds)}</span>
                    <span className={`sync-pill ${runner.syncStatus}`}>{runner.syncStatus}</span>
                    {/* Only actionable sync states are announced (see nextSyncAnnouncement); the pill stays visible. */}
                    <span className="sr-only" role="status">{syncAnnouncement}</span>
                </div>
            </div>

            {/* Undo Banner */}
            {runner.canUndo && !runner.undoableLoggedEntry && !showCompletionSheet && (
                <div className="undo-toast-banner" role="alert">
                    <span>Set removed</span>
                    <button type="button" className="undo-action-btn" onClick={handleRestoreRemoved}>
                        Undo
                    </button>
                </div>
            )}

            <div className="sr-only" role="status" aria-live="polite">{moveNotice}</div>
            <div className="undo-live-region" role="status" aria-live="polite">{showCompletionSheet ? null : runner.restoreNotice}</div>

            {runner.undoableLoggedEntry && !showCompletionSheet && (
                <LoggedSetUndoBanner
                    label={loggedSetLabel(runner.entries, runner.undoableLoggedEntry)}
                    context={loggedUndoStepTitle}
                    onUndo={handleUndoLoggedSet}
                />
            )}

            {/* Active Step Panel */}
            {activeStep && (
                <div className="active-step-panel">
                    <div className="active-step-header">
                        <div className="step-titles">
                            <div className="step-kind-row">
                                <span className="step-kind-badge">{activeStep.kind}</span>
                                <button
                                    type="button"
                                    className="swap-step-btn"
                                    onClick={() => setShowSwapModal(true)}
                                    title="Swap or modify this exercise"
                                >
                                    🔄 Swap Exercise
                                </button>
                                {/* The pair wraps as one unit, so "Later" is never orphaned on narrow phones.
                                    Hidden for a step that cannot move at all (a superset/circuit step, or the
                                    only step a planned block allows); a step that can move one way can always
                                    move back, so the pair never vanishes under the athlete's focus. */}
                                {(moveEarlier || moveLater) && (
                                <span className="move-step-group" role="group" aria-label="Reorder this exercise">
                                    {(['earlier', 'later'] as const).map(direction => {
                                        const move = direction === 'earlier' ? moveEarlier : moveLater;
                                        return (
                                            <button
                                                key={direction}
                                                type="button"
                                                className="move-step-btn"
                                                // aria-disabled (not disabled) keeps focus on the button at either end.
                                                aria-disabled={move ? undefined : true}
                                                onClick={() => {
                                                    if (move && runner.moveStep(move)) setMoveNotice(describeMove(definition, move));
                                                }}
                                                aria-label={`Move ${stepName(activeStep)} ${direction} in the session`}
                                            >
                                                {direction === 'earlier' ? '↑ Earlier' : '↓ Later'}
                                            </button>
                                        );
                                    })}
                                </span>
                                )}
                            </div>
                            <h3 className="step-name" ref={activeHeadingRef} tabIndex={-1}>
                                {stepName(activeStep)}
                            </h3>
                            {lastTime && (
                                <span className="previous-context-chip" data-testid="last-time">
                                    {formatLastTimeComparison(lastTime, OVERLOAD_HISTORY_WINDOW_DAYS)}
                                </span>
                            )}
                            {activeStep.notes && <p className="step-notes-text">{activeStep.notes}</p>}
                        </div>
                        <div className="step-target-summary">
                            {activeStep.dose?.kind === 'repetition' && (
                                <span>Target: {activeStep.dose.sets} sets × {typeof activeStep.dose.reps === 'number' ? activeStep.dose.reps : `${activeStep.dose.reps.min}-${activeStep.dose.reps.max}`} reps{activeStep.laterality === 'per_side' ? ' (each side)' : ''}</span>
                            )}
                            {activeStep.dose?.kind === 'duration' && (
                                <span>Target: {activeStep.dose.sets ? `${activeStep.dose.sets} sets × ` : ''}{typeof activeStep.dose.seconds === 'number' ? activeStep.dose.seconds : `${activeStep.dose.seconds.min}-${activeStep.dose.seconds.max}`}s{activeStep.laterality === 'per_side' ? ' (each side)' : ''}</span>
                            )}
                            {activeStep.dose?.kind === 'distance' && (
                                <span>Target: {activeStep.dose.sets ? `${activeStep.dose.sets} sets × ` : ''}{typeof activeStep.dose.meters === 'number' ? `${activeStep.dose.meters}m` : (typeof activeStep.dose.metres === 'number' ? `${activeStep.dose.metres}m` : 'Distance')}{activeStep.laterality === 'per_side' ? ' (each side)' : ''}</span>
                            )}
                            {activeStep.laterality === 'per_side' && (
                                <span className="laterality-tag">Unilateral (Left &amp; Right)</span>
                            )}
                            {activeEffort && <span>Effort: {activeEffort}</span>}
                            {activeStep.load && <span>Load: {formatSessionLoad(activeStep.load)}</span>}
                            {activeStep.rest !== undefined && <span>Rest: {formatRange(activeStep.rest)} sec</span>}
                            {activeStep.tempo && <span>Tempo: {formatTempoBreakdown(activeStep.tempo)}</span>}
                        </div>
                    </div>
                    {mode === 'assessment' && activeBlock?.role === 'test' && (
                        <div className="assessment-runner-hint" role="note">
                            <span>📏 <strong>Testing attempt:</strong> Perform attempt and note your measurement. You will log the exact numbers at the end of the session.</span>
                        </div>
                    )}
                    {activeStep.stopConditions && activeStep.stopConditions.length > 0 && (
                        <ul className="step-stop-conditions">
                            {activeStep.stopConditions.map(condition => <li key={condition}>Stop: {condition}</li>)}
                        </ul>
                    )}
                    {activeBlock && (
                        <GroupProgress
                            block={activeBlock}
                            entries={entries}
                            activeStepIndex={runner.activeStepIndex}
                            onSelectStep={stepIndex => selectStepAndFocus(runner.activeBlockIndex, stepIndex)}
                        />
                    )}

                    {/* An authored branch point blocks every other control at this step until
                        it is answered (D-MCHOICE) -- no code path changes a prescribed step
                        without a recorded athlete action. */}
                    {dueChoice ? (
                        <ChoiceCard
                            choice={dueChoice}
                            ineligibleOptionIds={runner.ineligibleOptionIds}
                            onSelect={(optionId, reason) => runner.logChoice(dueChoice.id, optionId, reason)}
                        />
                    ) : (
                        /* Step Input Card */
                        <div className="input-card-container">
                            {/* A rest is advisory, not a lock. Keep the countdown and its controls
                             * alongside the active logging form until it reaches zero or is skipped. */}
                            {runner.isRestRunning && (
                                <div className="rest-timer-banner" role="status" aria-live="polite">
                                    <div className="rest-timer-info">
                                        <span>☕ Rest: <strong>{runner.restSecondsRemaining}s</strong></span>
                                        {restNextStep && (
                                            <span className="rest-next-preview">
                                                Next: {stepName(restNextStep)}
                                            </span>
                                        )}
                                    </div>
                                    <div className="rest-timer-actions">
                                        <button type="button" className="rest-adjust-btn" onClick={() => runner.addRestSeconds(30)}>
                                            +30s
                                        </button>
                                        <button type="button" className="skip-rest-btn" onClick={runner.skipRestTimer}>
                                            Skip Rest
                                        </button>
                                    </div>
                                </div>
                            )}
                            {inputProfile === 'repetition_mass' || inputProfile === 'repetition_bodyweight' ? (
                                <RepetitionInputCard
                                    key={activeStep.id}
                                    step={activeStep}
                                    suggestedWeightKg={suggestedWeightKg}
                                    suggestedReps={suggestedReps}
                                    defaultIsWarmup={activeBlock?.role === 'warmup'}
                                    onSubmit={handleEntrySubmit}
                                />
                            ) : inputProfile === 'duration_hold' ? (
                                <DurationInputCard
                                    key={`${activeStep.id}:${exerciseIdentity(activeStep)}`}
                                    step={activeStep}
                                    suggestedLoadKg={suggestedLoadKg}
                                    suggestedSeconds={suggestedSeconds}
                                    nextSide={nextHoldSide(activeStep, entries)}
                                    performedEntryCount={activeStepEntries.filter(entry => entry.payload.kind === 'duration').length}
                                    onSubmit={handleEntrySubmit}
                                    onWorkStarted={runner.endRestForStartedWork}
                                />
                            ) : inputProfile === 'distance_split' ? (
                                <DistanceInputCard
                                    key={`${activeStep.id}:${exerciseIdentity(activeStep)}`}
                                    step={activeStep}
                                    suggestedLoadKg={suggestedLoadKg}
                                    nextSide={activeStep.laterality === 'per_side' ? nextHoldSide(activeStep, entries) : undefined}
                                    performedEntryCount={activeStepEntries.filter(entry => entry.payload.kind === 'distance').length}
                                    onSubmit={handleEntrySubmit}
                                />
                            ) : (
                                <CheckoffInputCard
                                    key={activeStep.id}
                                    step={activeStep}
                                    onSubmit={handleEntrySubmit}
                                />
                            )}
                        </div>
                    )}

                    {/* Logged Sets for Active Step */}
                    <div className="logged-entries-section">
                        <h4 className="entries-heading">Performed for this step ({activeStepEntries.length})</h4>
                        {activeStepEntries.length === 0 ? (
                            <p className="no-entries-note">No work logged for this step yet.</p>
                        ) : (
                            <ul className="entries-list">
                                {activeStepEntries.map((entry, idx) => (
                                    <li key={entry.id} className="entry-row">
                                        {editingEntryId === entry.id ? (
                                            <div className="entry-edit-box">
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    value={editWeight}
                                                    onChange={e => setEditWeight(e.target.value)}
                                                    placeholder="kg"
                                                    className="edit-input"
                                                    aria-label={`Weight for set ${idx + 1} in kilograms`}
                                                    aria-invalid={editError ? true : undefined}
                                                    aria-describedby={editError ? 'set-edit-error' : undefined}
                                                />
                                                <input
                                                    type="number"
                                                    step="1"
                                                    value={editReps}
                                                    onChange={e => setEditReps(e.target.value)}
                                                    placeholder="reps"
                                                    className="edit-input"
                                                    aria-label={`Repetitions for set ${idx + 1}`}
                                                    aria-invalid={editError ? true : undefined}
                                                    aria-describedby={editError ? 'set-edit-error' : undefined}
                                                />
                                                <button type="button" className="save-edit-btn" onClick={() => { void handleSaveEdit(entry.id); }}>
                                                    Save
                                                </button>
                                                <button type="button" className="cancel-edit-btn" onClick={() => { setEditError(null); setEditingEntryId(null); }}>
                                                    Cancel
                                                </button>
                                                {editError && <p id="set-edit-error" className="session-runner-error" role="alert">{editError}</p>}
                                            </div>
                                        ) : (
                                            <>
                                                <div className="entry-details">
                                                    <span className="set-num">#{idx + 1}</span>
                                                    {entry.payload.kind === 'repetition' && (
                                                        <span className="set-metrics">
                                                            {entry.payload.weightKg ? `${entry.payload.weightKg} kg × ` : ''}{entry.payload.reps} reps
                                                            {entry.payload.jumpHeightCm !== undefined && <span> · best {entry.payload.jumpHeightCm} cm</span>}
                                                            {entry.payload.jumpDistanceMeters !== undefined && <span> · best {entry.payload.jumpDistanceMeters} m</span>}
                                                            {entry.payload.isWarmup && <span className="warmup-badge"> (warm-up)</span>}
                                                            {entry.payload.gauge && <span className="gauge-badge"> [{entry.payload.gauge.scale}: {entry.payload.gauge.scale === 'velocity_loss' ? entry.payload.gauge.percent : (entry.payload.gauge.scale === 'technical' ? (entry.payload.gauge.met ? 'met' : 'failed') : entry.payload.gauge.value)}]</span>}
                                                        </span>
                                                    )}
                                                    {entry.payload.kind === 'duration' && (
                                                        <span className="set-metrics">{entry.side === 'left' || entry.side === 'right' ? `${entry.side} · ` : ''}{entry.payload.seconds}s hold{entry.payload.gauge && <span className="gauge-badge"> [RPE {entry.payload.gauge.value}]</span>}</span>
                                                    )}
                                                    {entry.payload.kind === 'distance' && (
                                                        <span className="set-metrics">{entry.side === 'left' || entry.side === 'right' ? `${entry.side} · ` : ''}{entry.payload.loadKg ? `${entry.payload.loadKg} kg × ` : ''}{entry.payload.meters}m {entry.payload.durationSeconds ? `(${entry.payload.durationSeconds}s)` : ''}{entry.payload.gauge && <span className="gauge-badge"> [RPE {entry.payload.gauge.value}]</span>}</span>
                                                    )}
                                                    {entry.payload.kind === 'checkoff' && (
                                                        <span className="set-metrics">✓ Completed</span>
                                                    )}
                                                    {entry.payload.kind === 'choice' && (
                                                        <span className="set-metrics">
                                                            Chose: {describeChoiceEntry(entry)}
                                                            {entry.payload.reason && ` — ${entry.payload.reason}`}
                                                        </span>
                                                    )}
                                                </div>
                                                <SessionEntryActions
                                                    entry={entry}
                                                    index={idx}
                                                    isEffectiveChoice={entry.payload.kind === 'choice' && effectiveChoiceEntryIds.has(entry.id)}
                                                    onEdit={() => handleStartEdit(entry)}
                                                    onRemove={() => { void runner.removeEntry(entry.id); }}
                                                    onCorrectChoice={() => setCorrectingChoiceEntryId(entry.id)}
                                                />
                                                {correctingChoiceEntryId === entry.id
                                                    && entry.payload.kind === 'choice'
                                                    && effectiveChoiceEntryIds.has(entry.id)
                                                    && findChoiceForEntry(entry) && (
                                                        <div className="choice-correction-panel">
                                                            <p className="choice-trigger">Record a corrected choice. The original event remains in history.</p>
                                                            <ChoiceCard
                                                                choice={findChoiceForEntry(entry)!}
                                                                ineligibleOptionIds={runner.ineligibleOptionIds}
                                                                onSelect={async (optionId, reason) => {
                                                                    const choice = findChoiceForEntry(entry);
                                                                    if (!choice) return;
                                                                    await runner.logChoice(choice.id, optionId, reason, entry.id);
                                                                    setCorrectingChoiceEntryId(null);
                                                                }}
                                                            />
                                                            <button type="button" className="choice-cancel-btn" onClick={() => setCorrectingChoiceEntryId(null)}>
                                                                Cancel correction
                                                            </button>
                                                        </div>
                                                    )}
                                            </>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            )}

            {/* Authored order and manual selection stay available below the current task. */}
            <nav className="step-nav-ribbon" aria-label="Workout steps">
                {definition.blocks.map((block, bIdx) => (
                    <div key={block.id} className="block-nav-group">
                        <span className="block-role-label">{block.title || block.role}</span>
                        <div className="step-pills">
                            {block.steps.map((step, sIdx) => {
                                const stepCompletedSets = stepCompletedCounts.get(step.id) ?? 0;
                                const navProgress = describeStepNavigatorProgress(block, step, stepCompletedSets);
                                const isStepComplete = navProgress.complete;
                                const isCurrent = runner.activeBlockIndex === bIdx && runner.activeStepIndex === sIdx;
                                const canDrag = isReorderableBlock(block);
                                return (
                                    <button
                                        key={step.id}
                                        type="button"
                                        className={`step-nav-pill ${isCurrent ? 'active' : ''} ${isStepComplete ? 'completed' : ''} ${dropTargetStepId === step.id ? 'drop-target' : ''}`}
                                        draggable={canDrag}
                                        onDragStart={canDrag ? event => {
                                            event.dataTransfer.setData(STEP_DRAG_MIME, step.id);
                                            event.dataTransfer.effectAllowed = 'move';
                                            setDraggingStepId(step.id);
                                        } : undefined}
                                        onDragOver={canDrag ? event => {
                                            if (!event.dataTransfer.types.includes(STEP_DRAG_MIME)) return;
                                            if (!draggingStepId) return;
                                            const overRect = event.currentTarget.getBoundingClientRect();
                                            const overPosition = event.clientX < overRect.left + overRect.width / 2 ? 'before' : 'after';
                                            // Same side as the drop handler, so a highlighted drop is always applied.
                                            if (!canApplyStepMove(definition.blocks, { stepId: draggingStepId, targetStepId: step.id, position: overPosition })) {
                                                setDropTargetStepId(current => (current === step.id ? null : current));
                                                return;
                                            }
                                            event.preventDefault();
                                            event.dataTransfer.dropEffect = 'move';
                                            setDropTargetStepId(step.id);
                                        } : undefined}
                                        onDragLeave={canDrag ? () => setDropTargetStepId(current => (current === step.id ? null : current)) : undefined}
                                        onDragEnd={() => {
                                            setDropTargetStepId(null);
                                            setDraggingStepId(null);
                                        }}
                                        onDrop={canDrag ? event => {
                                            event.preventDefault();
                                            setDropTargetStepId(null);
                                            const draggedId = event.dataTransfer.getData(STEP_DRAG_MIME);
                                            if (!draggedId) return;
                                            const rect = event.currentTarget.getBoundingClientRect();
                                            const position = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                                            const move = { stepId: draggedId, targetStepId: step.id, position } as const;
                                            // Announce only what actually happened: a drop the block rules refuse changes nothing.
                                            if (runner.moveStep(move)) setMoveNotice(describeMove(definition, move));
                                        } : undefined}
                                        aria-current={isCurrent ? 'step' : undefined}
                                        onClick={() => selectStepAndFocus(bIdx, sIdx)}
                                    >
                                        <span className="step-nav-pill-name">{isStepComplete ? '✓ ' : ''}{stepName(step)}</span>
                                        <span className="step-nav-pill-meta">
                                            {navProgress.progressText} · {navProgress.requirement === 'optional' ? 'Optional' : 'Required'}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ))}
                <button
                    type="button"
                    className="add-exercise-btn"
                    onClick={() => setShowAddExerciseModal(true)}
                >
                    + Add exercise
                </button>
            </nav>

            {/* Bottom Actions */}
            <div className="session-bottom-bar">
                <button
                    type="button"
                    className="finish-session-btn"
                    onClick={() => setShowCompletionSheet(true)}
                >
                    Finish Session ({comparison.completedStepsCount}/{comparison.totalPlannedSteps} complete)
                </button>
                <button
                    type="button"
                    className="abandon-session-btn"
                    onClick={() => {
                        setShowAbandonConfirmation(true);
                        setShowCompletionSheet(true);
                    }}
                >
                    Abandon
                </button>
            </div>

            {/* Completion Sheet */}
            {/* #495: save-as-template is a secondary action inside completion. The sheet stays
                mounted but hidden while the title editor owns the modal layer, preserving any
                sRPE, completion, fatigue, notes, or tissue feedback already entered. */}
            {showCompletionSheet && (
                <SessionCompletionSheet
                    startedAt={runner.execution.startedAt}
                    elapsedSeconds={runner.elapsedSeconds}
                    totalSets={completedSetTotal}
                    retainedEntryCount={entries.filter(entry => entry.payload.kind !== 'choice').length}
                    hasUnsavedEntries={mayHaveUnsavedSets(runner.syncStatus)}
                    steps={stepSummaries}
                    saving={isFinishing}
                    openAbandonConfirmation={showAbandonConfirmation}
                    error={completionError}
                    hidden={showSaveTemplateModal}
                    recordKind={mode === 'assessment' ? 'AssessmentAttempt' : 'SessionExecution'}
                    onCancel={() => {
                        setShowCompletionSheet(false);
                        setShowAbandonConfirmation(false);
                        setCompletionError(null);
                    }}
                    onSaveTemplate={() => {
                        setCustomTemplateTitle(definition.title);
                        setSaveTemplateError(null);
                        setSaveTemplateSuccess(null);
                        setShowSaveTemplateModal(true);
                    }}
                    onComplete={payload => finishSession(
                        () => runner.completeSession(payload),
                        'Could not save completion feedback. Your session is still open, so you can retry.',
                    )}
                    onAbandon={() => finishSession(
                        () => runner.abandonSession(),
                        'Could not abandon the session. It remains open, so you can retry.',
                    )}
                />
            )}

            {/* Exercise Swap Modal */}
            {showSwapModal && activeStep && (
                <ExerciseSwapModal
                    step={activeStep}
                    onSwap={(replacement) => {
                        runner.substituteStepExercise(runner.activeBlockIndex, runner.activeStepIndex, replacement);
                        setShowSwapModal(false);
                    }}
                    onClose={() => setShowSwapModal(false)}
                />
            )}

            {/* Add an exercise performed beyond the plan */}
            {showAddExerciseModal && (
                <ExerciseSwapModal
                    step={ADD_EXERCISE_BASE_STEP}
                    mode="add"
                    onSwap={(exercise) => {
                        runner.addExerciseStep(exercise);
                        setShowAddExerciseModal(false);
                        setFocusNextStep(true);
                    }}
                    onClose={() => setShowAddExerciseModal(false)}
                />
            )}

            {/* Save Custom Template Modal */}
            {showSaveTemplateModal && (
                <div className="modal-overlay overlay-viewport" role="dialog" aria-modal="true" aria-labelledby="save-template-modal-title">
                    <div ref={saveTemplatePanelRef} className="exercise-swap-modal save-template-modal overlay-panel" tabIndex={-1}>
                        <div className="swap-modal-header">
                            <h3 id="save-template-modal-title">Save as Custom Template</h3>
                            <button
                                type="button"
                                className="close-btn"
                                onClick={() => {
                                    setShowSaveTemplateModal(false);
                                }}
                                disabled={isSavingTemplate || Boolean(saveTemplateSuccess)}
                                aria-label="Close"
                            >
                                ✕
                            </button>
                        </div>
                        <p className="swap-subtitle">
                            Save your adjusted workout (including any swapped exercises) so you can start it again anytime.
                        </p>
                        {saveTemplateError && <p className="session-runner-error" role="alert">{saveTemplateError}</p>}
                        {saveTemplateSuccess && <p className="save-template-success" role="status">✓ {saveTemplateSuccess}</p>}
                        <label className="swap-input-group">
                            <span className="swap-label">Template Title</span>
                            <input
                                type="text"
                                className="swap-input-box"
                                value={customTemplateTitle}
                                onChange={e => setCustomTemplateTitle(e.target.value)}
                                placeholder="e.g. Upper-Body Absorption (Single Dumbbell)"
                            />
                        </label>
                        <div className="swap-modal-actions">
                            <button
                                type="button"
                                className="cancel-swap-btn"
                                onClick={() => {
                                    setShowSaveTemplateModal(false);
                                }}
                                disabled={isSavingTemplate || Boolean(saveTemplateSuccess)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="confirm-swap-btn"
                                disabled={isSavingTemplate || !customTemplateTitle.trim() || Boolean(saveTemplateSuccess)}
                                onClick={handleSaveCustomTemplate}
                            >
                                {isSavingTemplate ? 'Saving…' : saveTemplateSuccess ? 'Saved' : 'Save Template'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
