import { describe, expect, it } from 'vitest';
import { percentLoadErrors, unknownFieldWarnings } from '../sessions/externalPlanImportChecks';
import { validateExternalPlanImport } from '../sessions/externalPlanValidation';
import { EXTERNAL_PLAN_SCHEMA_V6 } from '../sessions/externalPlanV6';
import type { PlanningAuthorityMode } from '../ledger/planningAuthorityMode';
import type { SessionBlock } from '../sessions/models';
import { EXERCISES_BY_ID } from '../workouts/exercises';
import { buildAiPromptTemplate } from './externalPlanImportPrompt';

const MODES: PlanningAuthorityMode[] = ['engine', 'ledger'];

function exampleBlock(prompt: string): SessionBlock {
    const match = prompt.match(/Example strength block:\n(\{.*\})/);
    expect(match).not.toBeNull();
    return JSON.parse(match![1]) as SessionBlock;
}

function minimalPlan(block: SessionBlock) {
    return {
        schema: EXTERNAL_PLAN_SCHEMA_V6, planId: 'block', revision: 1, title: 'Block',
        startDate: '2026-08-17', weekCount: 1, restDays: [],
        sessions: [{
            id: 'w1-squat', title: 'Squat', priority: 'key',
            placement: { week: 1, preferredDay: 'tuesday', flexibility: 'preferred', ifMissed: 'drop' },
            gating: { modality: 'strength', intensity: 'hard', durationMin: 45, durationMax: 60, environment: 'indoor', equipment: ['free_weights'] },
            definition: { schemaVersion: 1, id: 'w1-squat', revision: 1, title: 'Squat', intent: 'training', blocks: [block] },
        }],
    };
}

describe.each(MODES)('buildAiPromptTemplate (%s mode)', mode => {
    const prompt = buildAiPromptTemplate(mode);

    it('ships an example block that passes the real validator and import checks', () => {
        const block = exampleBlock(prompt);
        const raw = minimalPlan(block);
        expect(validateExternalPlanImport(raw)).toMatchObject({ isValid: true, errors: [] });
        expect(percentLoadErrors(raw)).toEqual([]);
        expect(unknownFieldWarnings(raw)).toEqual([]);
        expect(block.steps.map(step => step.load?.kind)).toEqual(['mass', 'relative_step']);
        expect(block.steps[0].effort?.rpe).toBeDefined();
    });

    it('names only catalog exercise ids that exist, including the main barbell lifts', () => {
        const listed = prompt.match(/known movements — e\.g\. (.*?) — or use/)![1].split(', ');
        const inExample = exampleBlock(prompt).steps.map(step => step.exerciseRef?.kind === 'catalog' ? step.exerciseRef.exerciseId : '');
        expect([...listed, ...inExample].filter(id => !EXERCISES_BY_ID.has(id))).toEqual([]);
        expect(listed).toEqual(expect.arrayContaining([
            'back_squat', 'front_squat', 'conventional_deadlift', 'romanian_deadlift', 'bench_press',
            'barbell_overhead_press', 'barbell_push_press', 'hang_power_clean', 'power_clean_from_floor',
        ]));
    });

    it('documents the prescription fields without contradicting the autoregulation rule', () => {
        for (const text of [
            'percent_one_rm', 'relative_step', 'bodyweight', 'band', 'descriptive', 'unloaded',
            'rpe', 'rir', '1–10', '0–10', 'tempo', 'laterality', 'optional', 'alternatives', 'stopConditions',
            'not readiness rules', 'Do not encode readiness or autoregulation rules',
        ]) expect(prompt).toContain(text);
    });
});
