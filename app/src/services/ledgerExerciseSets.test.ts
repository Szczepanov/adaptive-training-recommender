import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionDefinition, SessionEntry } from '../sessions/models';
import { buildSessionLevelChoices, buildStructuredStepDetails } from '../training-occurrence/structuredSetDetail';
import type { CompletedWorkoutView } from '../training-occurrence/completedWorkoutView';
import { formatCompletedWorkoutMarkdown } from '../training-occurrence/completedWorkoutMarkdown';
const outbox = vi.hoisted(() => vi.fn());
vi.mock('./diaryOutbox', () => ({ readDiaryOutbox: outbox }));
import { projectStructuredWork } from './ledgerStructuredWork';

const definition = { schemaVersion: 2, id: 'w-1', revision: 1, title: 'Strength', intent: 'training', blocks: [
    { id: 'main', role: 'main', executionMode: 'sequential', steps: [
        { id: 'squat', kind: 'exercise', title: 'Back Squat', dose: { kind: 'repetition', sets: 3, reps: 5 }, load: { kind: 'mass', kg: 100 }, effort: { rpe: 7 } },
        { id: 'press', kind: 'exercise', title: 'Press', dose: { kind: 'repetition', sets: 3, reps: 8 } },
        { id: 'row', kind: 'exercise', title: 'Row', dose: { kind: 'repetition', sets: 3, reps: 8 } },
    ] },
] } as unknown as SessionDefinition;

let sequence = 0;
const entry = (stepId: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    sequence += 1;
    return { id: `e${sequence}`, stepId, completedAt: `2026-11-19T10:00:${String(sequence).padStart(2, '0')}Z`,
        payload: { kind: 'repetition', setIndex: 0, ...payload }, ...extra } as unknown as SessionEntry;
};
const entries = [
    entry('squat', { reps: 5, weightKg: 60, isWarmup: true }),
    entry('squat', { reps: 5, weightKg: 100, gauge: { scale: 'rpe_rts', value: 8 } }),
    entry('squat', { reps: 5, weightKg: 100 }),
    entry('press', { reps: 8, weightKg: 30 }, { exerciseRef: { kind: 'unresolved_free_text', name: 'Landmine press' } }),
    entry('extra', { reps: 12 }, { exerciseRef: { kind: 'unresolved_free_text', name: 'Face pull' } }),
];
const source = { kind: 'catalog', workoutId: 'w-1', catalogVersion: '1' };
const record = { execution: { executionId: 'exec-1', sessionSource: source, date: '2026-11-19', state: 'completed', startedAt: '2026-11-19T10:00:00Z' }, entries };
const project = (resolve = async () => ({ definition })) => projectStructuredWork(
    'owner', [{ kind: 'structured_execution', executionId: 'exec-1' }], new Map([['exec-1', record as never]]), true, resolve as never);

function reportExerciseLines(): string[] {
    const view = { performedOccurrenceId: 'pto-1', sourceKeys: [], sourceBadge: { hasStructured: true, hasProvider: false, providers: [] },
        reconciliation: {}, sourceReads: { structured: { status: 'available' }, outbox: { status: 'not_read' } },
        garminExerciseSetsAreDiagnosticOnly: true, structured: { title: 'Strength', comparison: {}, performedRest: 'not_recorded',
            entryInvalidRecords: 0, sessionChoices: buildSessionLevelChoices(definition, entries),
            steps: buildStructuredStepDetails(definition, entries, []), execution: { executionId: 'exec-1', state: 'completed' } },
    } as unknown as CompletedWorkoutView;
    const report = formatCompletedWorkoutMarkdown(view, '2026-11-20T00:00:00Z');
    const start = report.indexOf('\n## ') + 1;
    return report.slice(start, report.indexOf('\nmissing:') > 0 ? report.indexOf('\nmissing:') : report.indexOf('\nref:'))
        .split('\n').filter(Boolean).map(line => line.replace(/^## /, ''));
}

const squatRef = { kind: 'catalog', exerciseId: 'back_squat' };
const variant = {
    ...definition, blocks: [{ id: 'main', role: 'main', executionMode: 'sequential', steps: [
        { id: 'top', kind: 'exercise', title: 'Top set', exerciseRef: squatRef, laterality: 'per_side',
            effort: { kind: 'rpe', target: 8 }, dose: { kind: 'repetition', sets: 1, reps: 3 } },
        { id: 'back', kind: 'exercise', title: 'Back-off', load: { kind: 'relative_step', stepId: 'top', percent: 90 },
            dose: { kind: 'checkoff', rounds: 2 } },
    ] }],
} as unknown as SessionDefinition;

const projectWith = (def: unknown, logged: SessionEntry[]) => projectStructuredWork('owner',
    [{ kind: 'structured_execution', executionId: 'exec-1' }],
    new Map([['exec-1', { ...record, entries: logged } as never]]), true, (async () => ({ definition: def })) as never);
const linesOf = (result: Awaited<ReturnType<typeof projectWith>>) => (result.exerciseSets as { value: string[] }).value;

describe('exerciseSets', () => {
    beforeEach(() => outbox.mockReturnValue({ status: 'read', queued: 0, failed: 0 }));

    it('says performed as only when the exercise differs from the authored one', async () => {
        const logged = [
            entry('top', { reps: 3, weightKg: 140 }, { exerciseRef: squatRef }),
            entry('top', { reps: 3, weightKg: 140 }, { exerciseRef: { kind: 'unresolved_free_text', name: 'Box squat' } }),
        ];
        const lines = linesOf(await projectWith(variant, logged));
        expect(lines.filter(line => line.includes('performed as'))).toEqual([expect.stringContaining('performed as Box squat')]);
    });

    it('names laterality, legacy effort, rounds and the referenced step in headings', async () => {
        const lines = linesOf(await projectWith(variant, [entry('top', { reps: 3 }, { exerciseRef: squatRef })]));
        expect(lines[0]).toBe('Top set — planned 1×3 per side, RPE 8');
        expect(lines).toContain('Not performed: Back-off (planned 2 rounds @ 90% of Top set)');
    });

    it('counts block rounds as the planned sets, like the exported set count', async () => {
        const circuit = { ...definition, blocks: [{ ...definition.blocks[0], executionMode: 'circuit', rounds: 4,
            steps: [{ id: 'row', kind: 'exercise', title: 'Row', dose: { kind: 'repetition', sets: 1, reps: 5 } }] }] };
        const result = await projectWith(circuit, []);
        expect(linesOf(result)).toEqual(['Not performed: Row (planned 4×5, 4 block rounds)']);
        expect(result.setCounts?.planned).toEqual({ value: 4 });
    });

    it('accepts any recorded effort, not only RIR or RPE', async () => {
        const lines = linesOf(await projectWith(definition, [
            entry('squat', { reps: 5, gauge: { scale: 'velocity_loss', percent: 20 } }),
            entry('squat', { reps: 5, gauge: { scale: 'technical', met: true } }),
        ]));
        expect(lines.join('\n')).toMatch(/velocity loss 20%[^]*technique met/);
        expect(lines.join('\n')).not.toContain('effort not recorded');
    });

    it('withholds only the session whose stored sets are partly invalid', async () => {
        const rows = new Map([['exec-1', record as never], ['exec-2', { ...record, invalidEntries: 1 } as never]]);
        const of = (executionId: string) => projectStructuredWork('owner', [{ kind: 'structured_execution', executionId }],
            rows, true, (async () => ({ definition })) as never);
        expect(linesOf(await of('exec-1'))).not.toHaveLength(0);
        expect(await of('exec-2')).toMatchObject({ exerciseSets: { value: null, state: 'unavailable' },
            setCounts: { work: { value: null, state: 'unavailable' } } });
    });

    it.each([
        [{ status: 'read', queued: 0, failed: 2 }, '2 logged changes failed to save on this device'],
        [{ status: 'unreadable' }, "this device's save queue could not be read"],
    ])('reports an incomplete set log for %j', async (snapshot, reason) => {
        outbox.mockReturnValue(snapshot);
        const lines = linesOf(await project());
        expect(outbox).toHaveBeenCalledWith('owner', 'exec-1');
        expect(lines[0]).toBe(`set log: may be incomplete (${reason})`);
        expect(lines.some(line => line.startsWith('Unknown: Row (planned 3×8)'))).toBe(true);
        expect(lines.some(line => line.startsWith('Not performed'))).toBe(false);
    });

    it('degrades one unformattable session to invalid, keeping its set counts', async () => {
        const broken = { ...definition, blocks: [{ ...definition.blocks[0], steps: [{ id: 'squat', kind: 'exercise', title: 7 }] }] };
        const result = await projectWith(broken, entries);
        expect(result.exerciseSets).toEqual({ value: null, state: 'invalid' });
        expect(result.setCounts?.work.value).not.toBeNull();
    });

    it('builds no lines and reads no outbox when detail is not wanted', async () => {
        outbox.mockClear();
        const result = await projectStructuredWork('owner', [{ kind: 'structured_execution', executionId: 'exec-1' }],
            new Map([['exec-1', record as never]]), true, (async () => ({ definition })) as never, false);
        expect(result).not.toHaveProperty('exerciseSets');
        expect(outbox).not.toHaveBeenCalled();
    });

    it('matches the session report line for line, apart from the explicit missing effort', async () => {
        const result = await project();
        const lines = (result.exerciseSets as { value: string[] }).value;
        expect(lines.map(line => line.trim().replace(', effort not recorded', ''))).toEqual(
            // The report repeats an added exercise's own name on its sets; the export does not.
            reportExerciseLines().map(line => line.replace(' · performed as Face pull', '')));
        expect(lines).toContain('  warm-up: 5 @ 60 kg');
        expect(lines).toContain('  1: 5 @ 100 kg, RPE 8');
        expect(lines).toContain('  2: 5 @ 100 kg, effort not recorded');
        expect(lines.some(line => line.startsWith('Press — swapped to Landmine press'))).toBe(true);
        expect(lines).toContain('Added: Face pull (unplanned)');
        expect(lines.some(line => line.startsWith('Not performed: Row (planned 3×8)'))).toBe(true);
        expect(lines.join('\n')).not.toContain('rest ');
    });

    it('leaves the session report wording unchanged', () => {
        expect(reportExerciseLines().join('\n')).not.toContain('effort not recorded');
    });

    it('is null with the definition state, never an empty list', async () => {
        const result = await project((async () => ({ state: 'invalid' })) as never);
        expect(result.exerciseSets).toEqual({ value: null, state: 'invalid' });
    });

    it('is unavailable when the executions could not be read', async () => {
        const result = await projectStructuredWork('owner', [{ kind: 'structured_execution', executionId: 'gone' }], new Map(), true);
        expect(result.exerciseSets).toEqual({ value: null, state: 'unavailable' });
    });
});
