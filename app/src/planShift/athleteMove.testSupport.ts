/** Synthetic plans for the athlete-move tests. The plan starts on Monday 2027-01-04. */
import { resolvePlacement } from '../engine/externalPlacement';
import type { ExternalPlacementAssignment, ExternalTrainingPlan, ExternalWeekday, FixedActivity } from '../engine/models';
import type { ActiveExternalPlan, GovernedPlanDay } from '../services/activeExternalPlanService';
import { addDaysToLocalDateString } from '../utils/localDate';
import type { MoveContext } from './athleteMove';
import { annotateDayOrder } from './dayOrder';

export const MONDAY = '2027-01-04';
export const SATURDAY = '2027-01-02';

export interface MoveSessionSpec {
    id: string;
    day: ExternalWeekday;
    week?: number;
    flexibility?: 'fixed' | 'preferred';
    order?: number;
    after?: string;
}

export function activePlan(specs: readonly MoveSessionSpec[], options: {
    assignments?: ExternalPlacementAssignment[]; planId?: string; restDays?: { id: string; week: number; day: ExternalWeekday }[];
} = {}): ActiveExternalPlan {
    const plan = {
        schema: 'adaptive-training-recommender/external-plan@6', planId: options.planId ?? 'synthetic-block', revision: 1,
        title: 'Synthetic block', startDate: MONDAY, weekCount: 2, restDays: options.restDays ?? [],
        sessions: specs.map(spec => ({
            id: spec.id, title: `Session ${spec.id}`, priority: 'key',
            placement: { week: spec.week ?? 1, preferredDay: spec.day, flexibility: spec.flexibility ?? 'preferred', ifMissed: 'carry_forward' },
            gating: { modality: 'strength', intensity: 'moderate', durationMin: 30, durationMax: 60, environment: 'either', equipment: [] },
            ...(spec.order === undefined ? {} : { intraday: { window: { startLocal: '07:00', endLocal: '08:00' }, bundleId: 'b',
                order: spec.order, ...(spec.after ? { afterSessionId: spec.after } : {}) } }),
        })),
    } as unknown as ExternalTrainingPlan;
    const placement = options.assignments
        ? { userId: 'athlete-a', planId: plan.planId, revision: 1, assignments: options.assignments, updatedAt: '2027-01-02T08:00:00.000Z' } : null;
    return {
        header: { userId: 'athlete-a', planId: plan.planId, revision: 1, title: plan.title, startDate: MONDAY, weekCount: 2,
            contentHash: 'h', importedAt: '2027-01-01T00:00:00.000Z', supersededFrom: MONDAY, updatedAt: '2027-01-01T00:00:00.000Z' },
        plan, placement, placed: annotateDayOrder(resolvePlacement(plan, placement), plan, placement),
    };
}

/** Seven days from Saturday; before Monday a date is governed only when a session sits on it. */
export function weekFrom(source: ActiveExternalPlan, today = SATURDAY): GovernedPlanDay[] {
    return Array.from({ length: 7 }, (_, offset) => {
        const date = addDaysToLocalDateString(today, offset);
        return { date, active: date >= MONDAY || source.placed.some(item => item.date === date) ? source : null };
    });
}

export const context = (source: ActiveExternalPlan, extra: Partial<MoveContext> = {}): MoveContext =>
    ({ today: SATURDAY, days: weekFrom(source), fixedActivities: [] as FixedActivity[], ...extra });
