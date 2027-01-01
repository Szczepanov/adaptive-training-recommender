/** Synthetic `external-plan@6` content that passes the import validator. */
import type { ExternalWeekday } from '../engine/models';
import fixture from '../sessions/fixtures/01-full-body-maintenance.json';
import { EXTERNAL_PLAN_SCHEMA_V6, type ExternalPlanSessionV6, type ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';

type Flexibility = ExternalPlanSessionV6['placement']['flexibility'];

export function executableSession(id: string, week: number, day: ExternalWeekday,
    { flexibility = 'preferred', ifMissed = 'carry_forward', ...extra }: { flexibility?: Flexibility; ifMissed?: 'drop' | 'carry_forward' } & Record<string, unknown> = {}): ExternalPlanSessionV6 {
    return {
        id, title: `Session ${id}`, priority: 'key',
        placement: { week, preferredDay: day, flexibility, ifMissed },
        gating: { modality: 'strength', intensity: 'moderate', durationMin: 30, durationMax: 60, environment: 'either', equipment: [] },
        definition: fixture, ...extra,
    } as unknown as ExternalPlanSessionV6;
}

export function executablePlan(sessions: ExternalPlanSessionV6[], options: Partial<ExternalTrainingPlanV6> = {}): ExternalTrainingPlanV6 {
    return { schema: EXTERNAL_PLAN_SCHEMA_V6, planId: 'synthetic-block', revision: 1, title: 'Synthetic block',
        startDate: '2027-01-04', weekCount: 4, restDays: [], sessions, ...options } as ExternalTrainingPlanV6;
}
