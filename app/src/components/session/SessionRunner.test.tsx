import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
    SessionRunner,
    reportableSessionExecution,
    resolveCompanionPromptCopy,
    resolveEmptyTemplateGuidance,
    resolveRepetitionWeightSuggestion,
    resolveNextDueStep,
    resolveRestPreviewStep,
    resolveInitialSessionStartOptions,
    resolveRedFlagLaunchGate,
} from './SessionRunner';
import { useSessionRunner } from '../../hooks/useSessionRunner';
import { formatSessionLoad } from '../../sessions/loadDisplay';
import { DurationInputCard } from './inputs/DurationInputCard';
import { DistanceInputCard } from './inputs/DistanceInputCard';
import { RepetitionInputCard } from './inputs/RepetitionInputCard';
import { GroupProgress } from './GroupProgress';
import type { SessionDefinition, SessionEntry, SessionStep } from '../../sessions/models';

vi.mock('../../hooks/useSessionRunner', () => ({
    useSessionRunner: vi.fn(() => ({
        activeStep: null,
        activeBlock: null,
        activeBlockIndex: 0,
        activeStepIndex: 0,
        definition: null,
        entries: [],
        execution: null,
        isRestoring: false,
    })),
}));

vi.mock('../../hooks/useOverloadHistory', () => ({
    OVERLOAD_HISTORY_WINDOW_DAYS: 90,
    useOverloadHistory: () => ({ loading: false, error: null, invalidRecords: 0, selected: null, exercises: [], history: [], select: vi.fn() }),
}));

vi.mock('../../services/sessionDefinitionService', () => ({
    sessionDefinitionService: {
        getDefinitionRevision: vi.fn(),
        listDefinitionHeaders: vi.fn(),
    },
}));

const repetitionStep = (id: string, sets: number, load?: SessionStep['load']): SessionStep => ({
    id,
    kind: 'exercise',
    title: id,
    exerciseRef: { kind: 'catalog', exerciseId: id },
    dose: { kind: 'repetition', sets, reps: 5 },
    ...(load ? { load } : {}),
});

const repetitionEntry = (stepId: string, index: number): SessionEntry => ({
    id: `${stepId}-${index}`,
    executionId: 'exec-1',
    stepId,
    exerciseRef: { kind: 'catalog', exerciseId: stepId },
    completedAt: `2026-09-01T12:00:0${index}.000Z`,
    createdAt: `2026-09-01T12:00:0${index}.000Z`,
    updatedAt: `2026-09-01T12:00:0${index}.000Z`,
    payload: { kind: 'repetition', setIndex: index, reps: 5 },
});

const definitionWithBlock = (
    executionMode: 'sequential' | 'superset',
    steps: SessionStep[],
): SessionDefinition => ({
    schemaVersion: 1,
    id: 'test-session',
    revision: 1,
    title: 'Test session',
    intent: 'training',
    blocks: [{ id: 'main', role: 'main', executionMode, steps }],
});

it('waits for a conclusive restore before reporting that no active workout exists', () => {
    expect(reportableSessionExecution({ execution: null, isRestoring: true, resumeStatus: 'none' })).toBeUndefined();
    expect(reportableSessionExecution({ execution: null, isRestoring: false, resumeStatus: 'degraded' })).toBeUndefined();
    expect(reportableSessionExecution({ execution: null, isRestoring: false, resumeStatus: 'none' })).toBeNull();
});

it('shows a read-only recovery state instead of a fixture launcher when resume is degraded', () => {
    vi.mocked(useSessionRunner).mockReturnValueOnce({
        definition: null, execution: { state: 'in_progress' }, entries: [],
        isRestoring: false, resumeStatus: 'degraded', ineligibleOptionIds: new Set<string>(),
    } as unknown as ReturnType<typeof useSessionRunner>);
    const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);
    expect(html).toContain('Session recovery needs attention');
    expect(html).toContain('Retry recovery');
    expect(html).not.toContain('Start Session');
});

describe('SessionRunner session picker', () => {
    it('collapses creation to one New session entry instead of parallel actions (#495)', () => {
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);

        expect(html).toContain('Start a Structured Session');
        expect(html).toContain('New session');
        // Fixture/template libraries stay behind the chooser, not top-level.
        expect(html).not.toContain('Start Session →');
        expect(html).not.toContain('Import session JSON');
        expect(html).not.toContain('Build session');
    });

    it('describes only the authoring actions that the current caller actually exposes', () => {
        expect(resolveEmptyTemplateGuidance(true, true)).toBe(
            'No saved templates yet — start from a reviewed fixture, import JSON, or build one manually.',
        );
        expect(resolveEmptyTemplateGuidance(true, false)).toBe(
            'No saved templates yet — start from a reviewed fixture or import JSON.',
        );
        expect(resolveEmptyTemplateGuidance(false, true)).toBe(
            'No saved templates yet — start from a reviewed fixture or build one manually.',
        );
        expect(resolveEmptyTemplateGuidance(false, false)).toBe(
            'No saved templates yet — start from a reviewed fixture, or import or build one from the Sessions screen.',
        );
    });

    it('keeps save-as-template out of the active-run top bar (#495)', () => {
        const step = repetitionStep('squat', 3);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step,
            activeBlock: definition.blocks[0],
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: false,
            syncStatus: 'synced',
            canUndo: false,
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);

        expect(html).toContain('⏱️');
        expect(html).not.toContain('Save Template');
        expect(html).not.toContain('save-template-header-btn');
    });

    it('keeps set logging before long history during rest and names each history action', () => {
        const step = repetitionStep('squat', 10);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step,
            activeBlock: definition.blocks[0],
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries: Array.from({ length: 8 }, (_, index) => repetitionEntry(step.id, index + 1)),
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: true,
            restSecondsRemaining: 30,
            syncStatus: 'synced',
            canUndo: false,
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);

        expect(html.indexOf('Skip Rest')).toBeLessThan(html.indexOf('aria-label="Log repetition set"'));
        expect(html.indexOf('aria-label="Log repetition set"')).toBeLessThan(html.indexOf('Performed for this step'));
        expect(html).toContain('aria-label="Edit set 1"');
        expect(html).toContain('aria-label="Remove set 1"');
        expect(html).toContain('aria-label="Remove set 8"');
    });

    it('offers the newest undo only: the just-logged set outranks a stale removed-set restore (#724)', () => {
        const step = repetitionStep('squat', 3);
        const definition = definitionWithBlock('sequential', [step]);
        const entries = [repetitionEntry(step.id, 1), repetitionEntry(step.id, 2)];
        const base = {
            activeStep: step,
            activeBlock: definition.blocks[0],
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries,
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: false,
            restSecondsRemaining: 0,
            syncStatus: 'synced',
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        };
        vi.mocked(useSessionRunner).mockReturnValueOnce({ ...base, canUndo: false, undoableLoggedEntry: entries[1] } as unknown as ReturnType<typeof useSessionRunner>);
        const logged = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(logged).toContain('Set 2 logged');
        expect(logged).toContain('Undo set 2');
        expect(logged).not.toContain('Set removed');

        // A stale earlier removal (canUndo) must never hide the newer logged-set Undo.
        vi.mocked(useSessionRunner).mockReturnValueOnce({ ...base, canUndo: true, lastRemovedEntry: entries[0], undoableLoggedEntry: entries[1] } as unknown as ReturnType<typeof useSessionRunner>);
        const both = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(both).toContain('Undo set 2');
        expect(both).not.toContain('Set removed');

        vi.mocked(useSessionRunner).mockReturnValueOnce({ ...base, canUndo: true, lastRemovedEntry: entries[1], undoableLoggedEntry: null } as unknown as ReturnType<typeof useSessionRunner>);
        const removed = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(removed).toContain('Set removed');
        expect(removed).not.toContain('Set 2 logged');

        vi.mocked(useSessionRunner).mockReturnValueOnce({ ...base, canUndo: false, undoableLoggedEntry: null } as unknown as ReturnType<typeof useSessionRunner>);
        expect(renderToStaticMarkup(<SessionRunner userId="user-1" />)).not.toContain('logged</span>');
    });

    it('shows the active exercise and Log before authored manual navigation', () => {
        const step = repetitionStep('squat', 1);
        const definition = definitionWithBlock('sequential', [step, repetitionStep('row', 1)]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step, activeBlock: definition.blocks[0], activeBlockIndex: 0, activeStepIndex: 0,
            definition, entries: [], execution: { state: 'in_progress' }, isRestoring: false,
            elapsedSeconds: 0, isRestRunning: false, syncStatus: 'synced', canUndo: false,
            sessionEnded: false, ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(html.indexOf('class="active-step-panel"')).toBeLessThan(html.indexOf('aria-label="Workout steps"'));
        expect(html.indexOf('aria-label="Log repetition set"')).toBeLessThan(html.indexOf('aria-label="Workout steps"'));
        expect(html).toContain('class="step-nav-pill active');
        expect(html).toContain('0/1 set · Required');
        expect(html).toContain('>row</span>');
    });

    it.each(['queued', 'unavailable'] as const)('feeds the %s sync status to the live region and keeps the visible pill', status => {
        const step = repetitionStep('squat', 1);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step, activeBlock: definition.blocks[0], activeBlockIndex: 0, activeStepIndex: 0,
            definition, entries: [], execution: { state: 'in_progress' }, isRestoring: false,
            elapsedSeconds: 0, isRestRunning: false, syncStatus: status, canUndo: false,
            sessionEnded: false, ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(html).toContain(`<span class="sync-pill ${status}">${status}</span>`);
        expect(html).toContain(`<span class="sr-only" role="status">Sync status: ${status}</span>`);
    });

    it.each(['synced', 'pending'] as const)('keeps the live region empty for routine %s sync status', status => {
        const step = repetitionStep('squat', 1);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step, activeBlock: definition.blocks[0], activeBlockIndex: 0, activeStepIndex: 0,
            definition, entries: [], execution: { state: 'in_progress' }, isRestoring: false,
            elapsedSeconds: 0, isRestRunning: false, syncStatus: status, canUndo: false,
            sessionEnded: false, ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(html).toContain(`<span class="sync-pill ${status}">${status}</span>`);
        expect(html).toContain('<span class="sr-only" role="status"></span>');
    });

    it('shows target progress and required/optional status for every authored step, plus the summary', () => {
        const required = repetitionStep('squat', 3);
        const bonus = { ...repetitionStep('curl', 2), optional: true };
        const definition = { ...definitionWithBlock('sequential', [required, bonus]), summary: 'Heavy squat day' };
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: required, activeBlock: definition.blocks[0], activeBlockIndex: 0, activeStepIndex: 0,
            definition, entries: [], execution: { state: 'in_progress' }, isRestoring: false,
            elapsedSeconds: 0, isRestRunning: false, syncStatus: 'synced', canUndo: false,
            sessionEnded: false, ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);
        expect(html).toContain('0/3 sets · Required');
        expect(html).toContain('0/2 sets · Optional');
        expect(html).toContain('Heavy squat day');
    });

    it('tints the running header for locked assessments (#496)', () => {
        const step = repetitionStep('squat', 3);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step,
            activeBlock: definition.blocks[0],
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: false,
            syncStatus: 'synced',
            canUndo: false,
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" mode="assessment" />);

        expect(html).toContain('runner-mode-assessment');
        expect(html).toContain('Locked assessment');
    });

    it('renders guidance hint during assessment test block', () => {
        const step = repetitionStep('broad-jump', 3);
        const definition = definitionWithBlock('sequential', [step]);
        const testBlock = { ...definition.blocks[0], role: 'test' as const };
        definition.blocks[0] = testBlock;
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step,
            activeBlock: testBlock,
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: false,
            syncStatus: 'synced',
            canUndo: false,
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" mode="assessment" />);

        expect(html).toContain('assessment-runner-hint');
        expect(html).toContain('Perform attempt and note your measurement');
    });

    it('leaves the running header untinted for normal sessions (#496)', () => {
        const step = repetitionStep('squat', 3);
        const definition = definitionWithBlock('sequential', [step]);
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: step,
            activeBlock: definition.blocks[0],
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
            elapsedSeconds: 0,
            isRestRunning: false,
            syncStatus: 'synced',
            canUndo: false,
            sessionEnded: false,
            ineligibleOptionIds: new Set<string>(),
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);

        expect(html).not.toContain('runner-mode-assessment');
        expect(html).not.toContain('Locked assessment');
    });

    it('offers a Home recovery action when the stored prescription cannot be restored (#493)', () => {
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: null,
            activeBlock: null,
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition: null,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" onClose={() => {}} />);

        expect(html).toContain('Active session needs its stored prescription');
        expect(html).toContain('Back to Home');
        expect(html).toContain('Return Home, then reopen the session that started it');
        expect(html).not.toContain('Back to Sessions');
    });

    it('keeps explicit recovery guidance in isolated harnesses without a close handler (#493)', () => {
        vi.mocked(useSessionRunner).mockReturnValueOnce({
            activeStep: null,
            activeBlock: null,
            activeBlockIndex: 0,
            activeStepIndex: 0,
            definition: null,
            entries: [],
            execution: { state: 'in_progress' },
            isRestoring: false,
        } as unknown as ReturnType<typeof useSessionRunner>);
        const html = renderToStaticMarkup(<SessionRunner userId="user-1" />);

        expect(html).toContain('Active session needs its stored prescription');
        expect(html).toContain('Return Home, then reopen the session that started it');
    });
});

describe('resolveCompanionPromptCopy', () => {
    it('labels a single companion as a follow-up, not the next workout block (#494)', () => {
        const copy = resolveCompanionPromptCopy('Full-body maintenance', 1);

        expect(copy.heading).toBe('Follow-up companion available');
        expect(copy.subheading).toContain('follow-up');
        expect(copy.subheading).toContain('not your next workout block');
    });

    it('keeps the follow-up framing for multiple companions (#494)', () => {
        const copy = resolveCompanionPromptCopy('Full-body maintenance', 2);

        expect(copy.heading).toBe('Follow-up companions available');
        expect(copy.subheading).toContain('2 separately executable follow-up companions');
        expect(copy.subheading).toContain('not your next workout block');
    });
});

describe('formatSessionLoad', () => {
    it('keeps an explicit ramp instruction visible without inferring kilograms', () => {
        expect(formatSessionLoad({ kind: 'descriptive', display: 'Empty bar, then light rehearsal load' })).toBe('Empty bar, then light rehearsal load');
        expect(formatSessionLoad({ kind: 'percent_one_rm', percent: 40 })).toBe('40% 1RM');
    });
});

describe('resolveRepetitionWeightSuggestion', () => {
    it('does not replace an explicit authored load with unrelated overload-history kilograms', () => {
        expect(resolveRepetitionWeightSuggestion(repetitionStep('squat', 2, { kind: 'bodyweight' }), undefined, 120)).toBeUndefined();
        expect(resolveRepetitionWeightSuggestion(repetitionStep('clean', 2, { kind: 'descriptive', display: 'Empty bar, then light rehearsal load' }), undefined, 90)).toBeUndefined();
        expect(resolveRepetitionWeightSuggestion(repetitionStep('bench', 2, { kind: 'percent_one_rm', percent: 40 }), undefined, 100)).toBeUndefined();
    });

    it('uses an exact authored mass, and then preserves the athlete-entered load for the next set', () => {
        const step = repetitionStep('row', 3, { kind: 'mass', kg: 20 });
        expect(resolveRepetitionWeightSuggestion(step, undefined, 50)).toBe(20);
        expect(resolveRepetitionWeightSuggestion(step, 22.5, 50)).toBe(22.5);
    });

    it('retains historical suggestions only when the prescription has no explicit load', () => {
        expect(resolveRepetitionWeightSuggestion(repetitionStep('deadlift', 3), undefined, 140)).toBe(140);
    });
});

describe('resolveRestPreviewStep', () => {
    it('keeps the preview on the current sequential exercise while prescribed sets remain', () => {
        const first = repetitionStep('front-squat', 3);
        const second = repetitionStep('bench', 2);
        const definition = definitionWithBlock('sequential', [first, second]);

        expect(resolveRestPreviewStep(definition, [repetitionEntry(first.id, 1)], 0, 0)?.id).toBe(first.id);
    });

    it('advances to the next sequential exercise once the current exercise is complete', () => {
        const first = repetitionStep('front-squat', 3);
        const second = repetitionStep('bench', 2);
        const definition = definitionWithBlock('sequential', [first, second]);
        const entries = [1, 2, 3].map(index => repetitionEntry(first.id, index));

        expect(resolveRestPreviewStep(definition, entries, 0, 0)?.id).toBe(second.id);
    });

    it('uses persisted rotation progress instead of authored list order for a superset', () => {
        const first = repetitionStep('press', 3);
        const second = repetitionStep('row', 3);
        const definition = definitionWithBlock('superset', [first, second]);
        const entries = [repetitionEntry(first.id, 1), repetitionEntry(second.id, 1)];

        expect(resolveRestPreviewStep(definition, entries, 0, 0)?.id).toBe(first.id);
    });

    it('does not count a warm-up set toward the current exercise\'s prescribed sets', () => {
        const first = repetitionStep('front-squat', 3);
        const second = repetitionStep('bench', 2);
        const definition = definitionWithBlock('sequential', [first, second]);
        const warmup = repetitionEntry(first.id, 0);
        const entries = [
            { ...warmup, payload: { kind: 'repetition' as const, setIndex: 0, reps: 5, isWarmup: true } },
            repetitionEntry(first.id, 1),
            repetitionEntry(first.id, 2),
        ];

        expect(resolveRestPreviewStep(definition, entries, 0, 0)?.id).toBe(first.id);
    });
});

describe('resolveNextDueStep', () => {
    it('waits for the final sequential set, then chooses the next step and finally completion', () => {
        const first = repetitionStep('press', 2);
        const second = repetitionStep('row', 1);
        const definition = definitionWithBlock('sequential', [first, second]);
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1)], 0, 0)).toEqual({ blockIndex: 0, stepIndex: 0 });
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('press', 2)], 0, 0)).toEqual({ blockIndex: 0, stepIndex: 1 });
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('press', 2), repetitionEntry('row', 1)], 0, 1)).toBeNull();
    });

    it('keeps a rotating group balanced and moves to the next block when complete', () => {
        const definition: SessionDefinition = {
            ...definitionWithBlock('superset', [repetitionStep('press', 1), repetitionStep('row', 1)]),
            blocks: [
                definitionWithBlock('superset', [repetitionStep('press', 1), repetitionStep('row', 1)]).blocks[0],
                { id: 'cooldown', role: 'cooldown', executionMode: 'sequential', steps: [repetitionStep('stretch', 1)] },
            ],
        };
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1)], 0, 0)).toEqual({ blockIndex: 0, stepIndex: 1 });
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('row', 1)], 0, 1)).toEqual({ blockIndex: 1, stepIndex: 0 });
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('row', 1), repetitionEntry('stretch', 1)], 1, 0)).toBeNull();
    });

    it('wraps to earlier required work after logging a manually selected final step', () => {
        const definition = definitionWithBlock('sequential', [repetitionStep('press', 1), repetitionStep('row', 1)]);
        expect(resolveNextDueStep(definition, [repetitionEntry('row', 1)], 0, 1)).toEqual({ blockIndex: 0, stepIndex: 0 });
        expect(resolveNextDueStep(definition, [repetitionEntry('row', 1), repetitionEntry('press', 1)], 0, 0)).toBeNull();
    });

    it('skips optional steps in a completed rotating group', () => {
        const group = definitionWithBlock('superset', [repetitionStep('press', 1), repetitionStep('row', 1)]).blocks[0];
        group.steps.push({ ...repetitionStep('bonus', 1), optional: true });
        const definition: SessionDefinition = {
            ...definitionWithBlock('superset', group.steps),
            blocks: [group, { id: 'cooldown', role: 'cooldown', executionMode: 'sequential', steps: [repetitionStep('stretch', 1)] }],
        };
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('row', 1)], 0, 1))
            .toEqual({ blockIndex: 1, stepIndex: 0 });
    });

    it('skips untouched optional sequential work while following later required work', () => {
        const first = repetitionStep('press', 1);
        const optional = { ...repetitionStep('bonus', 2), optional: true };
        const last = repetitionStep('row', 1);
        const definition = definitionWithBlock('sequential', [first, optional, last]);
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1)], 0, 0))
            .toEqual({ blockIndex: 0, stepIndex: 2 });
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1), repetitionEntry('row', 1)], 0, 2))
            .toBeNull();
    });

    it('does not auto-enter an all-optional rotating block', () => {
        const required = definitionWithBlock('sequential', [repetitionStep('press', 1)]).blocks[0];
        const optionalGroup = definitionWithBlock('superset', [
            { ...repetitionStep('bonus-a', 2), optional: true },
            { ...repetitionStep('bonus-b', 2), optional: true },
        ]).blocks[0];
        const cooldown = { id: 'cooldown', role: 'cooldown' as const, executionMode: 'sequential' as const, steps: [repetitionStep('stretch', 1)] };
        const definition: SessionDefinition = {
            ...definitionWithBlock('sequential', required.steps),
            blocks: [required, optionalGroup, cooldown],
        };
        expect(resolveNextDueStep(definition, [repetitionEntry('press', 1)], 0, 0))
            .toEqual({ blockIndex: 2, stepIndex: 0 });
    });

    it('waits for both sides of a final hold before returning completion', () => {
        const holdStep: SessionStep = { id: 'hold', kind: 'exercise', laterality: 'per_side', dose: { kind: 'duration', sets: 1, seconds: 30 } };
        const definition = definitionWithBlock('sequential', [holdStep]);
        const left: SessionEntry = { ...repetitionEntry('hold', 1), side: 'left', payload: { kind: 'duration', seconds: 30 } };
        const right: SessionEntry = { ...repetitionEntry('hold', 2), side: 'right', payload: { kind: 'duration', seconds: 30 } };
        expect(resolveRestPreviewStep(definition, [left], 0, 0)).toEqual(holdStep);
        expect(resolveNextDueStep(definition, [left], 0, 0)).toEqual({ blockIndex: 0, stepIndex: 0 });
        expect(resolveNextDueStep(definition, [left, right], 0, 0)).toBeNull();
    });
});

describe('logging controls', () => {
    it('uses Log visibly and specific accessible names for repetition and distance', () => {
        const repetition = renderToStaticMarkup(<RepetitionInputCard step={repetitionStep('press', 1)} onSubmit={() => {}} />);
        const distanceStep: SessionStep = { id: 'run', kind: 'exercise', dose: { kind: 'distance', sets: 1, meters: 100 } };
        const distance = renderToStaticMarkup(<DistanceInputCard step={distanceStep} onSubmit={() => {}} />);
        expect(repetition).toContain('aria-label="Log repetition set">Log</button>');
        expect(distance).toContain('aria-label="Log distance split">Log</button>');
    });

    it('offers each side its own hold timer and log action with the missing side selected', () => {
        const step: SessionStep = { id: 'hold', kind: 'exercise', laterality: 'per_side', dose: { kind: 'duration', sets: 1, seconds: 30 } };
        const left = renderToStaticMarkup(<DurationInputCard step={step} nextSide="left" onSubmit={() => {}} />);
        const right = renderToStaticMarkup(<DurationInputCard step={step} nextSide="right" onSubmit={() => {}} />);
        expect(left).toContain('aria-label="Start left hold timer"');
        expect(left).toContain('aria-label="Log left hold">Log</button>');
        expect(right).toContain('aria-label="Start right hold timer"');
        expect(right).toContain('aria-label="Log right hold">Log</button>');
        expect(right).toContain('Left side');
        expect(right).toContain('Right side');
    });
});

describe('visible group progress', () => {
    it('shows one completed set for two paired side entries', () => {
        const hold: SessionStep = { id: 'hold', kind: 'exercise', title: 'Hold', laterality: 'per_side', dose: { kind: 'duration', sets: 2, seconds: 30 } };
        const block = { ...definitionWithBlock('superset', [hold, repetitionStep('row', 2)]).blocks[0] };
        const left: SessionEntry = { ...repetitionEntry('hold', 1), side: 'left', payload: { kind: 'duration', seconds: 30 } };
        const right: SessionEntry = { ...repetitionEntry('hold', 2), side: 'right', payload: { kind: 'duration', seconds: 30 } };
        const html = renderToStaticMarkup(<GroupProgress block={block} entries={[left, right]} activeStepIndex={0} onSelectStep={() => {}} />);
        expect(html).toContain('Current: Hold (Set 2 of 2)');
        expect(html).not.toContain('Set 3 of 2');
    });
});

describe('resolveInitialSessionStartOptions', () => {
    const definition = definitionWithBlock('sequential', [repetitionStep('squat', 3)]);
    const sessionSource = { kind: 'manual', definitionId: 'test-session', revision: 1, contentHash: 'sha256:test' } as const;

    it('passes the recorded reduced choice from the binding to the runner (#1152)', () => {
        const options = resolveInitialSessionStartOptions({
            definition,
            binding: { sessionSource, prescriptionHash: 'hash-1', occurrenceId: 'occ-1', executedDefinition: 'reduced' },
        });
        expect(options.executedDefinition).toBe('reduced');
    });

    it('leaves the choice absent when the launch did not record one, never inferring authored (#1152)', () => {
        const options = resolveInitialSessionStartOptions({ definition, binding: { sessionSource, prescriptionHash: 'hash-1' } });
        expect(options.executedDefinition).toBeUndefined();
    });
});

describe('SessionRunner launch FlagStrip and red-flag pause', () => {
    it('renders FlagStrip on the launch screen without blocking when no red flag is recorded', () => {
        const html = renderToStaticMarkup(
            <SessionRunner
                userId="user-1"
                todayCheckIn={null}
                flags={[
                    {
                        id: 'injury_constraint_touches_session',
                        active: true,
                        state: 'measured',
                        reasonCode: 'constraint_touches_session',
                        threshold: 'Knee constraint touches session',
                        inputs: [],
                    },
                    {
                        id: 'illness_anomaly',
                        active: null,
                        state: 'not_yet_supported',
                        reasonCode: 'ha7_release_gate_unmet',
                        threshold: 'Withheld until the HA7 release gate is met',
                        inputs: [],
                    },
                ]}
            />,
        );
        expect(html).toContain('Today’s checks');
        expect(html).toContain('Injury restrictions');
        expect(html).toContain('Automatic illness detection isn’t available');
        expect(html).not.toContain('Training paused for clinical evaluation');
    });

    it('shows clinical-evaluation pause and offers no Start when a red flag is recorded', () => {
        const html = renderToStaticMarkup(
            <SessionRunner
                userId="user-1"
                todayCheckIn={{
                    userId: 'user-1',
                    date: '2026-11-13',
                    readiness: 5,
                    sleepQuality: 6,
                    fatigue: 5,
                    soreness: 4,
                    mentalStress: 4,
                    motivation: 6,
                    painOrInjury: true,
                    illnessSymptoms: false,
                    alreadyTrainedToday: false,
                    unusuallyLimitedTime: false,
                    redFlags: { present: true, categories: ['neurological'] },
                } as never}
                flags={[]}
            />,
        );
        expect(html).toContain('Training paused for clinical evaluation');
        expect(html).not.toContain('Start session');
        expect(html).not.toContain('Start Session →');
    });
});

describe('resolveRedFlagLaunchGate (#1167 OQ2)', () => {
    const redFlagCheckIn = { redFlags: { present: true, categories: ['neurological'] } } as never;
    const cleanCheckIn = { redFlags: { present: false, categories: [] } } as never;

    it('drops an App-level import/build launch and blocks every start when a red flag is recorded', () => {
        const gate = resolveRedFlagLaunchGate({ todayCheckIn: undefined, loadedCheckIn: redFlagCheckIn, checkInLoad: 'loaded', hasUser: true });
        expect(gate).toMatchObject({ redFlagPaused: true, launchBlocked: true, initialLaunch: 'drop' });
    });

    it('holds launches while the check-in read is in flight instead of failing open', () => {
        const gate = resolveRedFlagLaunchGate({ todayCheckIn: undefined, loadedCheckIn: null, checkInLoad: 'loading', hasUser: true });
        expect(gate).toMatchObject({ redFlagPaused: false, redFlagCheckPending: true, launchBlocked: true, initialLaunch: 'wait' });
    });

    it('allows a launch with a notice when the check-in cannot be read', () => {
        const gate = resolveRedFlagLaunchGate({ todayCheckIn: undefined, loadedCheckIn: null, checkInLoad: 'unavailable', hasUser: true });
        expect(gate).toMatchObject({ redFlagCheckUnavailable: true, launchBlocked: false, initialLaunch: 'start' });
    });

    it('starts immediately when the check-in is clean or missing', () => {
        expect(resolveRedFlagLaunchGate({ todayCheckIn: undefined, loadedCheckIn: cleanCheckIn, checkInLoad: 'loaded', hasUser: true }))
            .toMatchObject({ launchBlocked: false, initialLaunch: 'start', redFlagCheckUnavailable: false });
        expect(resolveRedFlagLaunchGate({ todayCheckIn: undefined, loadedCheckIn: null, checkInLoad: 'loaded', hasUser: true }))
            .toMatchObject({ launchBlocked: false, initialLaunch: 'start' });
    });

    it('trusts an injected check-in prop over the loader state', () => {
        expect(resolveRedFlagLaunchGate({ todayCheckIn: redFlagCheckIn, loadedCheckIn: null, checkInLoad: 'loading', hasUser: true }))
            .toMatchObject({ redFlagPaused: true, initialLaunch: 'drop' });
        expect(resolveRedFlagLaunchGate({ todayCheckIn: null, loadedCheckIn: null, checkInLoad: 'loading', hasUser: true }))
            .toMatchObject({ launchBlocked: false, initialLaunch: 'start' });
    });
});
