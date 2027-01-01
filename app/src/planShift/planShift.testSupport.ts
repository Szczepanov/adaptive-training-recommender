/** Synthetic plan builders shared by the planShift tests. */
import type { ExternalPlacementAssignment, ExternalPlanPlacement, ExternalTrainingPlan, ExternalWeekday } from '../engine/models';
import { resolvePlacement } from '../engine/externalPlacement';
import type { AnyExternalTrainingPlan } from '../sessions/externalPlanV2';
import { addDaysToLocalDateString } from '../utils/localDate';
import { planShift, type PlanShiftInput, type ShiftEvidence, type ShiftResult } from './planShift';

export const WEEK_START = '2027-01-04';
export const DAYS: readonly ExternalWeekday[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export interface SessionSpec {
    id: string;
    week: number;
    day: ExternalWeekday;
    flexibility?: 'fixed' | 'preferred' | 'any_day';
    ifMissed?: 'drop' | 'carry_forward' | 'reschedule_within_week';
    isEvent?: boolean;
}

export function syntheticPlan(sessions: readonly SessionSpec[], options: {
    startDate?: string; weekCount?: number; revision?: number; restDays?: { id: string; week: number; day: ExternalWeekday }[];
} = {}): AnyExternalTrainingPlan {
    return {
        schema: 'adaptive-training-recommender/external-plan@6',
        planId: 'synthetic-block', revision: options.revision ?? 1, title: 'Synthetic block',
        startDate: options.startDate ?? WEEK_START, weekCount: options.weekCount ?? 4,
        restDays: options.restDays ?? [],
        sessions: sessions.map(spec => ({
            id: spec.id, title: `Session ${spec.id}`, priority: 'key',
            placement: { week: spec.week, preferredDay: spec.day, flexibility: spec.flexibility ?? 'preferred', ifMissed: spec.ifMissed ?? 'carry_forward' },
            gating: { modality: 'Strength', intensity: 'moderate', durationMin: 45, durationMax: 60, environment: 'indoor', equipment: [] },
            ...(spec.isEvent ? { isEvent: true } : {}),
        })),
    } as unknown as AnyExternalTrainingPlan;
}

export const overlayOf = (plan: AnyExternalTrainingPlan, assignments: ExternalPlacementAssignment[]): ExternalPlanPlacement =>
    ({ userId: 'athlete-a', planId: plan.planId, revision: plan.revision, assignments, updatedAt: '2027-01-04T08:00:00.000Z' });

export function inputFor(plan: AnyExternalTrainingPlan, today: string, extra: Partial<PlanShiftInput> & { done?: Record<string, ShiftEvidence> } = {}): PlanShiftInput {
    const { done, ...rest } = extra;
    const overlay = rest.overlay ?? null;
    return {
        plan, overlay, placed: resolvePlacement(plan as unknown as ExternalTrainingPlan, overlay),
        effectiveFrom: plan.startDate, nextEffectiveFrom: null, today, trainingDays: DAYS, blockedDates: new Set(),
        evidence: new Map(Object.entries(done ?? {})), previousMissedSince: null, ...rest,
    };
}

export const shiftOn = (plan: AnyExternalTrainingPlan, today: string, extra: Parameters<typeof inputFor>[2] = {}): ShiftResult =>
    planShift(inputFor(plan, today, extra));

/** Session id to date, for occupying assignments only. */
export function datesOf(result: ShiftResult): Record<string, string> {
    if (result.kind !== 'shift') throw new Error(`Expected a shift, got ${JSON.stringify(result)}`);
    return Object.fromEntries(result.assignments.filter(item => item.status !== 'dropped' && item.status !== 'superseded')
        .map(item => [item.sessionId, item.date]));
}

export const plus = addDaysToLocalDateString;
