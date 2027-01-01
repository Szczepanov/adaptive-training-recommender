import { describe, expect, it } from 'vitest';
import { effortErrors, percentLoadErrors, timingErrors, unknownFieldWarnings } from './externalPlanImportChecks';
import { validateAnyExternalTrainingPlan, validateExternalPlanImport } from './externalPlanValidation';
import { EXTERNAL_PLAN_SCHEMA_V6 } from './externalPlanV6';
import type { SessionStep } from './models';

const squat = { kind: 'catalog', exerciseId: 'back_squat' };

function step(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { id: 'squat-top', kind: 'exercise', exerciseRef: squat, dose: { kind: 'repetition', sets: 1, reps: 5 }, ...overrides };
}

function definition(steps: Record<string, unknown>[]) {
    return {
        schemaVersion: 1, id: 'w1-squat', revision: 1, title: 'Squat', intent: 'training', dominantModality: 'strength',
        blocks: [{ id: 'main', role: 'main', executionMode: 'sequential', steps }],
    };
}

function plan(steps: Record<string, unknown>[], reduced?: Record<string, unknown>[]) {
    return {
        schema: EXTERNAL_PLAN_SCHEMA_V6, planId: 'block', revision: 1, title: 'Block',
        startDate: '2026-08-17', weekCount: 1, restDays: [],
        sessions: [{
            id: 'w1-squat', title: 'Squat', priority: 'key',
            placement: { week: 1, preferredDay: 'tuesday', flexibility: 'preferred', ifMissed: 'drop' },
            gating: { modality: 'strength', intensity: 'hard', durationMin: 45, durationMax: 60, environment: 'indoor', equipment: ['free_weights'] },
            definition: definition(steps),
            ...(reduced ? { scaling: { reducible: true, reducedDefinition: definition(reduced) } } : {}),
        }],
    };
}

describe('percent load errors at import', () => {
    it('accepts kg, RPE and a relative_step back-off', () => {
        const raw = plan([
            step({ load: { kind: 'mass', kg: 100 }, effort: { rpe: 8 } }),
            step({ id: 'squat-back', load: { kind: 'relative_step', stepId: 'squat-top', percent: 90 }, effort: { rir: { min: 2, max: 3 } } }),
        ]);
        expect(validateExternalPlanImport(raw)).toMatchObject({ isValid: true, errors: [] });
        expect(unknownFieldWarnings(raw)).toEqual([]);
    });

    it.each([
        ['percent_one_rm', { value: 75 }],
        ['percent_max', {}],
        ['relative_step', { stepId: 'squat-top', percent: '90' }],
        ['percent_one_rm', { percent: 0 }],
        ['percent_one_rm', { percent: -5 }],
    ])('rejects %s load %j at import but keeps it readable when stored', (kind, extra) => {
        const raw = plan([step(), step({ id: 'squat-back', load: { kind, ...extra } })]);
        const result = validateExternalPlanImport(raw);
        expect(result.isValid).toBe(false);
        expect(result.errors).toContainEqual({
            field: 'sessions[0].definition.blocks[0].steps[1].load.percent',
            message: `Session w1-squat, step squat-back: ${kind} load needs a positive number in "percent".`,
        });
        expect(validateAnyExternalTrainingPlan(raw).isValid).toBe(true);
    });

    it('checks alternatives and the reduced definition', () => {
        const bad = { kind: 'percent_one_rm', value: 70 };
        const raw = plan(
            [step({ alternatives: [{ id: 'alt', title: 'Front squat', exerciseRef: squat, load: bad }] })],
            [step({ load: bad })],
        );
        expect(percentLoadErrors(raw).map(error => error.field)).toEqual([
            'sessions[0].definition.blocks[0].steps[0].alternatives[0].load.percent',
            'sessions[0].scaling.reducedDefinition.blocks[0].steps[0].load.percent',
        ]);
    });

    it('tolerates malformed documents', () => {
        for (const raw of [null, 5, {}, { sessions: [null, { definition: { blocks: [null, { steps: [null] }] } }] }]) {
            expect(percentLoadErrors(raw)).toEqual([]);
            expect(unknownFieldWarnings(raw)).toEqual([]);
        }
    });
});

describe('effort errors at import', () => {
    it.each([
        { rpe: 8 }, { rpe: 7.5 }, { rpe: 1 }, { rpe: 10 }, { rpe: { min: 7, max: 8.5 } },
        { rir: 0 }, { rir: 10 }, { rir: { min: 2, max: 2 } },
        { kind: 'power', target: { min: 200, max: 220 } }, {},
    ])('accepts %j', effort => {
        expect(validateExternalPlanImport(plan([step({ effort })]))).toMatchObject({ isValid: true, errors: [] });
    });

    it.each([
        ['rpe', 'hard'], ['rpe', '8'], ['rpe', 12], ['rpe', 0], ['rpe', null], ['rpe', { min: 9, max: 7 }],
        ['rpe', { min: 7 }], ['rpe', { min: 7, max: 11 }], ['rir', -1], ['rir', 11], ['rir', { min: '1', max: 2 }],
    ])('rejects %s %j at import but keeps it readable when stored', (key, value) => {
        const raw = plan([step({ effort: { [key]: value } })]);
        const range = key === 'rpe' ? '1–10' : '0–10';
        expect(validateExternalPlanImport(raw).errors).toEqual([{
            field: `sessions[0].definition.blocks[0].steps[0].effort.${key}`,
            message: `Session w1-squat, step squat-top: effort "${key}" must be a number or {min, max} within ${range}.`,
        }]);
        expect(validateAnyExternalTrainingPlan(raw).isValid).toBe(true);
    });

    it.each(['hard', 8, null, [8]])('rejects non-object effort %j, including in the reduced definition', effort => {
        const raw = plan([step()], [step({ effort })]);
        expect(effortErrors(raw)).toEqual([{
            field: 'sessions[0].scaling.reducedDefinition.blocks[0].steps[0].effort',
            message: 'Session w1-squat, reduced form, step squat-top: "effort" must be an object such as {"rpe": 8} or {"rir": 2}.',
        }]);
    });
});

describe('rest and tempo errors at import', () => {
    it.each([{ rest: 0 }, { rest: 90 }, { rest: { min: 60, max: 90 } }, { rest: { min: 0, max: 0 } }, { tempo: '3-1-1-0' }])(
        'accepts %j', extra => {
            expect(validateExternalPlanImport(plan([step(extra)]))).toMatchObject({ isValid: true, errors: [] });
        });

    it.each([
        ['rest', null], ['rest', '90 s'], ['rest', -1], ['rest', { min: 90, max: 60 }], ['rest', { min: 60 }],
        ['tempo', 3010], ['tempo', null],
    ])('rejects %s %j at import but keeps it readable when stored', (key, value) => {
        const raw = plan([step({ [key]: value })]);
        expect(validateExternalPlanImport(raw).errors).toEqual([expect.objectContaining({
            field: `sessions[0].definition.blocks[0].steps[0].${key}` })]);
        expect(timingErrors(raw)).toHaveLength(1);
        expect(validateAnyExternalTrainingPlan(raw).isValid).toBe(true);
    });
});

describe('unknown field warnings', () => {
    it('names session, step and key on the step, load, effort, dose and alternatives', () => {
        const raw = plan([step({
            weight: 100,
            load: { kind: 'mass', kg: 100, unit: 'kg' },
            effort: { RPE: 8 },
            dose: { kind: 'repetition', sets: 1, reps: 5, rest: 90 },
            alternatives: [{ id: 'alt', title: 'Alt', exerciseRef: squat, notes: 'x', load: { kind: 'unloaded', kg: 1 }, dose: { kind: 'checkoff', reps: 2 } }],
        })]);
        const warning = (key: string) => `Session w1-squat, step squat-top: "${key}" is not a recognised field and will be ignored.`;
        expect(unknownFieldWarnings(raw)).toEqual([
            'weight', 'load.unit', 'dose.rest', 'effort.RPE',
            'alternatives[alt].notes', 'alternatives[alt].load.kg', 'alternatives[alt].dose.reps',
        ].map(warning));
    });

    it('marks warnings from the reduced definition and treats prototype names as unknown', () => {
        const raw = plan([step()], [step({ constructor: 1 })]);
        expect(unknownFieldWarnings(raw)).toEqual([
            'Session w1-squat, reduced form, step squat-top: "constructor" is not a recognised field and will be ignored.',
        ]);
    });

    it('stays silent for a fully featured valid step, including the metres alias', () => {
        const full: Required<SessionStep> = {
            id: 'carry', kind: 'exercise', title: 'Carry', exerciseRef: { kind: 'catalog', exerciseId: 'farmer_carry' },
            dose: { kind: 'distance', sets: 3, metres: 20, targetSplitSeconds: 10 }, load: { kind: 'mass', kg: { min: 20, max: 24 } },
            effort: { kind: 'rpe', target: 7, rpe: 7, rir: 3 }, quality: { technicalStop: true }, rest: 60, tempo: '30X1',
            laterality: 'per_side', compositionPatterns: ['upper_pull'],
            degradedComposition: { pattern: 'upper_pull', reason: 'x' }, optional: true,
            alternatives: [{ id: 'alt', title: 'Alt', exerciseRef: { kind: 'catalog', exerciseId: 'suitcase_carry' }, dose: { kind: 'distance', meters: 20 }, load: { kind: 'percent_one_rm', percent: 50, exerciseId: 'back_squat' } }],
            notes: 'n', stopConditions: ['Stop on sharp pain'], resolutionNote: 'r',
        };
        expect(unknownFieldWarnings(plan([full as unknown as Record<string, unknown>]))).toEqual([]);
    });
});
