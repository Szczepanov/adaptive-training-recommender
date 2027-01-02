import { describe, expect, it } from 'vitest';
import type { ExternalTrainingPlan, FixedActivity } from '../engine/models';
import { resolvePlacement } from '../engine/externalPlacement';
import { validateExternalPlanImport } from '../sessions/externalPlanValidation';
import { validateReplacementsAgainstPrevious } from '../sessions/externalPlanReplacements';
import type { ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { overlayOf, plus, shiftOn } from './planShift.testSupport';
import { executablePlan, executableSession } from './executablePlan.testSupport';
import { MAX_PLAN_WEEKS, placementForRevision, PlanRebaseError, rebasePlan, restoreSessions } from './rebasePlan';

const MON = '2027-01-04';
const resolve = (plan: ExternalTrainingPlanV6, overlay: Parameters<typeof resolvePlacement>[1] = null) =>
    resolvePlacement(plan as unknown as ExternalTrainingPlan, overlay);
const datesOf = (items: ReturnType<typeof resolve>) => Object.fromEntries(items.map(item => [item.session.id, item.date]));

describe('rebasePlan', () => {
    it('writes shifted dates into a valid revision that resolves to the same dates', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday'), executableSession('b', 1, 'wednesday'),
            executableSession('c', 1, 'friday', { flexibility: 'any_day' }), executableSession('d', 2, 'sunday', { flexibility: 'fixed' })]);
        const shifted = shiftOn(plan, plus(MON, 4));
        if (shifted.kind !== 'shift') throw new Error('expected shift');
        const overlay = overlayOf(plan, shifted.assignments);
        const next = rebasePlan(plan, resolve(plan, overlay));
        expect(validateExternalPlanImport(next).errors).toEqual([]);
        expect(next.revision).toBe(plan.revision + 1);
        expect(datesOf(resolve(next))).toEqual(datesOf(resolve(plan, overlay)));
        expect(next.sessions.map(item => item.placement.flexibility)).toEqual(['preferred', 'preferred', 'preferred', 'fixed']);
        expect(next.sessions.map(item => item.definition)).toEqual(plan.sessions.map(item => item.definition));
    });

    it('leaves out dropped and superseded sessions and keeps completed ones on their date', () => {
        const plan = executablePlan(['a', 'b', 'c'].map((id, index) => executableSession(id, 1, (['monday', 'tuesday', 'thursday'] as const)[index])));
        const overlay = overlayOf(plan, [{ sessionId: 'a', date: MON, status: 'completed' }, { sessionId: 'b', date: plus(MON, 1), status: 'dropped' },
            { sessionId: 'c', date: plus(MON, 3), status: 'superseded' }]);
        const next = rebasePlan(plan, resolve(plan, overlay));
        expect(datesOf(resolve(next))).toEqual({ a: MON });
        expect(placementForRevision(next, new Set(['a']))).toEqual([{ sessionId: 'a', date: MON, status: 'completed' }]);
    });

    it('pins a session placed by hand on a day with a fixed activity', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday')]);
        const fixed = [{ date: plus(MON, 2), isCompleted: false }] as unknown as FixedActivity[];
        const next = rebasePlan(plan, resolve(plan, overlayOf(plan, [{ sessionId: 'a', date: plus(MON, 2), status: 'moved' }])));
        const assignments = placementForRevision(next, new Set(), fixed);
        expect(assignments).toEqual([{ sessionId: 'a', date: plus(MON, 2), status: 'planned' }]);
        expect(placementForRevision(next, new Set())).toEqual([]);
    });

    it('pins a session that shares its day with a fixed one', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday'), executableSession('f', 1, 'tuesday', { flexibility: 'fixed' })]);
        const overlay = overlayOf(plan, [{ sessionId: 'a', date: plus(MON, 1), status: 'moved' }]);
        const next = rebasePlan(plan, resolve(plan, overlay));
        const assignments = placementForRevision(next, new Set());
        expect(assignments).toEqual([{ sessionId: 'a', date: plus(MON, 1), status: 'planned' }]);
        expect(datesOf(resolve(next, overlayOf(next, assignments)))).toEqual({ a: plus(MON, 1), f: plus(MON, 1) });
    });

    it('extends the plan up to 26 weeks and refuses beyond', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday')], { weekCount: 1 });
        const at = (date: string) => [{ session: { id: 'a' }, date, status: 'moved' as const }];
        expect(rebasePlan(plan, at(plus(MON, MAX_PLAN_WEEKS * 7 - 1))).weekCount).toBe(26);
        expect(() => rebasePlan(plan, at(plus(MON, MAX_PLAN_WEEKS * 7)))).toThrow(new PlanRebaseError('too_long',
            'This plan is now longer than 26 weeks. Remove sessions or start a new plan.'));
        // Moving the start back for a session ahead of it counts against the same limit.
        expect(() => rebasePlan(executablePlan([executableSession('a', 1, 'monday')], { weekCount: MAX_PLAN_WEEKS }),
            at(plus(MON, -1)))).toThrow(PlanRebaseError);
    });

    it('drops an inherited replacement that import would reject one revision later', () => {
        const plan = executablePlan([executableSession('new', 1, 'monday', { replacesSessionId: 'old' })], { revision: 2 });
        const next = rebasePlan(plan, resolve(plan));
        expect('replacesSessionId' in next.sessions[0]).toBe(false);
        expect(validateReplacementsAgainstPrevious(next, plan)).toEqual([]);
        expect(validateExternalPlanImport(next).isValid).toBe(true);
    });

    it('keeps a whole same-day bundle and unbundles a split one', () => {
        const intraday = (order: number) => ({ intraday: { bundleId: 'double', order, window: { startLocal: order === 1 ? '07:00' : '17:00', endLocal: order === 1 ? '09:00' : '19:00' } } });
        const plan = executablePlan([executableSession('am', 1, 'monday', intraday(1)), executableSession('pm', 1, 'monday', intraday(2))]);
        const shown = (am: string, pm: string) => [{ session: { id: 'am' }, date: am, status: 'moved' as const }, { session: { id: 'pm' }, date: pm, status: 'moved' as const }];
        const together = rebasePlan(plan, shown(plus(MON, 2), plus(MON, 2)));
        expect(together.sessions.every(item => item.intraday)).toBe(true);
        const split = rebasePlan(plan, shown(MON, plus(MON, 2)));
        expect(split.sessions.some(item => item.intraday)).toBe(false);
        expect(validateExternalPlanImport(split).errors).toEqual([]);
    });

    it('upgrades an older structured plan and refuses a text-only one', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday')]);
        const { restDays: _rest, ...older } = plan;
        void _rest;
        const v2 = { ...older, schema: 'adaptive-training-recommender/external-plan@2' } as never;
        expect(validateExternalPlanImport(rebasePlan(v2, resolve(plan))).errors).toEqual([]);
        const v1 = { ...older, schema: 'adaptive-training-recommender/external-plan@1',
            sessions: [{ ...plan.sessions[0], definition: undefined, prescription: { summary: 'Easy' } }] } as never;
        expect(() => rebasePlan(v1, [])).toThrow('older format');
    });
});

describe('rebasePlan with sessions moved ahead of the start', () => {
    const plan = executablePlan([executableSession('a', 1, 'monday'), executableSession('b', 1, 'wednesday'),
        executableSession('c', 2, 'friday')], { weekCount: 2, restDays: [{ id: 'r', week: 1, day: 'sunday' }],
        intentBlocks: [{ id: 'i', startWeek: 1, startDay: 'monday', endWeek: 2, endDay: 'sunday', objectives: [],
            reviewCadenceDays: 7, nextReviewWeek: 2, nextReviewDay: 'monday' }] });
    const overlay = overlayOf(plan, [{ sessionId: 'a', date: plus(MON, -2), status: 'moved', movedFrom: MON }]);

    it('starts a week earlier and keeps every absolute date', () => {
        const next = rebasePlan(plan, resolve(plan, overlay));
        expect(next.startDate).toBe(plus(MON, -7));
        expect(next.weekCount).toBe(3);
        expect(datesOf(resolve(next))).toEqual(datesOf(resolve(plan, overlay)));
        expect(next.restDays).toEqual([{ id: 'r', week: 2, day: 'sunday' }]);
        expect(next.intentBlocks?.[0]).toMatchObject({ startWeek: 2, endWeek: 3, nextReviewWeek: 3 });
    });

    it('stores an entry for a pinned session, so the plan still shows it before it takes effect', () => {
        const next = rebasePlan(plan, resolve(plan, overlay));
        expect(placementForRevision(next, new Set(), [], { pinned: new Set(['a']) }))
            .toEqual([{ sessionId: 'a', date: plus(MON, -2), status: 'planned' }]);
    });

    it('keeps the order the athlete chose for a shared day, and drops one the default already says', () => {
        const double = executablePlan([executableSession('a', 1, 'monday'), executableSession('b', 1, 'monday')]);
        expect(placementForRevision(double, new Set(), [], { dayOrders: new Map([['a', 2], ['b', 1]]) })).toEqual([
            { sessionId: 'a', date: MON, status: 'planned', dayOrder: 2 }, { sessionId: 'b', date: MON, status: 'planned', dayOrder: 1 }]);
        expect(placementForRevision(double, new Set(), [], { dayOrders: new Map([['a', 1], ['b', 2]]) })).toEqual([]);
    });
});

describe('restoreSessions', () => {
    const stored = executablePlan([executableSession('a', 1, 'monday'), executableSession('b', 1, 'wednesday')]);
    const draft = { ...executablePlan([executableSession('b', 1, 'wednesday')]),
        restDays: [{ id: 'rest', week: 1, day: 'thursday' as const }] };

    it('starts the draft earlier when the date precedes it, keeping every other date', () => {
        const next = restoreSessions(draft, stored, new Map([['a', plus(MON, -2)]]));
        expect(next).toMatchObject({ startDate: plus(MON, -7), weekCount: draft.weekCount + 1, restDays: [{ week: 2 }] });
        expect(datesOf(resolve(next))).toEqual({ a: plus(MON, -2), b: plus(MON, 2) });
        expect(validateExternalPlanImport(next).errors).toEqual([]);
    });

    it('refuses to grow past the longest plan', () => {
        const full = { ...draft, weekCount: MAX_PLAN_WEEKS };
        expect(() => restoreSessions(full, stored, new Map([['a', plus(MON, -2)]]))).toThrow(PlanRebaseError);
    });
});
