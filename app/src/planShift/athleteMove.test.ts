import { describe, expect, it } from 'vitest';
import type { FixedActivity } from '../engine/models';
import { validateExternalPlanPlacement } from '../engine/validation';
import { isMovable, planAthleteMove, type MovePlan, type SessionMove } from './athleteMove';
import { activePlan, context, MONDAY, SATURDAY } from './athleteMove.testSupport';

const move = (sessionId: string, fromDate: string, toDate: string, position = 99): SessionMove =>
    ({ sessionId, fromDate, toDate, position });
const saved = (plan: MovePlan) => {
    if (plan.kind !== 'save') throw new Error(`expected a save, got ${JSON.stringify(plan)}`);
    return plan.assignments;
};

describe('planAthleteMove', () => {
    const plan = () => activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'wednesday' }]);

    it('moves Monday\'s session to today, before the plan has started', () => {
        const source = plan();
        const assignments = saved(planAthleteMove(source, { ...move('a', MONDAY, SATURDAY), reason: { code: 'time' } }, context(source)));
        expect(assignments).toEqual([{ sessionId: 'a', date: SATURDAY, status: 'moved', reason: { code: 'time' }, movedFrom: MONDAY }]);
        expect(validateExternalPlanPlacement({ userId: 'u', planId: 'synthetic-block', revision: 1, assignments, updatedAt: '' }).errors).toEqual([]);
    });

    it('refuses a past day, a day outside the week, a rest day, a fixed activity and another plan', () => {
        const source = activePlan([{ id: 'a', day: 'monday' }], { restDays: [{ id: 'r', week: 1, day: 'tuesday' }] });
        const other = activePlan([{ id: 'x', day: 'friday' }], { planId: 'other-block' });
        const base = context(source);
        const withOther = { ...base, days: base.days.map(day => day.date === '2027-01-07' ? { ...day, active: other } : day),
            fixedActivities: [{ date: '2027-01-06', isCompleted: false }] as FixedActivity[] };
        for (const [date, text] of [['2027-01-01', 'today or a later'], ['2027-01-09', 'in this week'], ['2027-01-05', 'rest day'],
            ['2027-01-06', 'fixed activity'], ['2027-01-07', 'another imported plan']]) {
            const result = planAthleteMove(source, move('a', MONDAY, date), withOther);
            expect(result.kind === 'refused' && result.message).toContain(text);
        }
    });

    it('does not write when nothing changes', () => {
        const source = plan();
        expect(planAthleteMove(source, move('a', MONDAY, MONDAY, 0), context(source))).toEqual({ kind: 'noop' });
    });

    it('adds a second session to a day without an order when the default already says so', () => {
        const source = plan();
        const assignments = saved(planAthleteMove(source, move('a', MONDAY, '2027-01-06', 0), context(source)));
        // b is pinned so that the new assignment cannot push it off its authored day.
        expect(assignments).toEqual([
            { sessionId: 'a', date: '2027-01-06', status: 'moved', reason: null, movedFrom: MONDAY },
            { sessionId: 'b', date: '2027-01-06', status: 'planned' },
        ]);
    });

    it('orders the whole day when the chosen position differs, pinning the other session where it is', () => {
        const source = plan();
        const assignments = saved(planAthleteMove(source, move('a', MONDAY, '2027-01-06', 1), context(source)));
        expect(assignments).toEqual([
            { sessionId: 'b', date: '2027-01-06', status: 'planned', dayOrder: 1 },
            { sessionId: 'a', date: '2027-01-06', status: 'moved', reason: null, movedFrom: MONDAY, dayOrder: 2 },
        ]);
    });

    it('reorders within a day without inventing a date move, and keeps an earlier move as it was', () => {
        const source = activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'wednesday' }],
            { assignments: [{ sessionId: 'a', date: '2027-01-06', status: 'moved', reason: { code: 'travel' }, movedFrom: MONDAY },
                { sessionId: 'b', date: '2027-01-06', status: 'planned' }] });
        const assignments = saved(planAthleteMove(source, move('b', '2027-01-06', '2027-01-06', 0), context(source)));
        expect(assignments).toEqual([
            { sessionId: 'a', date: '2027-01-06', status: 'moved', reason: { code: 'travel' }, movedFrom: MONDAY, dayOrder: 2 },
            { sessionId: 'b', date: '2027-01-06', status: 'planned', dayOrder: 1 },
        ]);
    });

    it('clears a stale order from a session moved alone to another day', () => {
        const source = activePlan([{ id: 'a', day: 'monday' }], { assignments: [{ sessionId: 'a', date: MONDAY, status: 'planned', dayOrder: 2 }] });
        expect(saved(planAthleteMove(source, move('a', MONDAY, SATURDAY), context(source)))[0]).not.toHaveProperty('dayOrder');
    });

    it('allows no more than three open sessions on a day', () => {
        const source = activePlan([{ id: 'a', day: 'monday' }, ...['b', 'c', 'd'].map(id => ({ id, day: 'wednesday' as const }))]);
        const result = planAthleteMove(source, move('a', MONDAY, '2027-01-06'), context(source));
        expect(result.kind === 'refused' && result.message).toContain('already has 3 sessions');
    });

    it('keeps a dependent session after its prerequisite, by day and within a day', () => {
        const source = activePlan([{ id: 'first', day: 'wednesday', order: 0 }, { id: 'then', day: 'wednesday', order: 1, after: 'first' }]);
        const days = context(source);
        const earlier = planAthleteMove(source, move('then', '2027-01-06', '2027-01-05'), days);
        const later = planAthleteMove(source, move('first', '2027-01-06', '2027-01-07'), days);
        const swapped = planAthleteMove(source, move('then', '2027-01-06', '2027-01-06', 0), days);
        for (const result of [earlier, later, swapped]) expect(result.kind === 'refused' && result.message).toContain('has to come after');
        expect(planAthleteMove(source, move('then', '2027-01-06', '2027-01-07'), days).kind).toBe('save');
    });

    it('pins a session the move would otherwise push off its day', () => {
        const source = activePlan([{ id: 'a', day: 'monday' }, { id: 'b', day: 'thursday' }]);
        const assignments = saved(planAthleteMove(source, move('a', MONDAY, '2027-01-07', 0), context(source)));
        expect(assignments).toContainEqual({ sessionId: 'b', date: '2027-01-07', status: 'planned' });
    });

    it('offers moving only to open, movable, not started sessions from today on', () => {
        const [item] = activePlan([{ id: 'a', day: 'monday' }]).placed;
        expect(isMovable(item, SATURDAY)).toBe(true);
        expect(isMovable({ ...item, status: 'completed' }, SATURDAY)).toBe(false);
        expect(isMovable(item, '2027-01-05')).toBe(false);
        expect(isMovable(item, SATURDAY, new Set(['a']))).toBe(false);
        expect(isMovable(activePlan([{ id: 'f', day: 'monday', flexibility: 'fixed' }]).placed[0], SATURDAY)).toBe(false);
    });

    it('rejects a day position outside the allowed range', () => {
        const placement = (dayOrder: unknown) => validateExternalPlanPlacement({ userId: 'u', planId: 'p', revision: 1, updatedAt: '',
            assignments: [{ sessionId: 'a', date: MONDAY, status: 'planned', dayOrder }] });
        expect(placement(2).isValid).toBe(true);
        for (const bad of [0, 1.5, '1', 10000]) expect(placement(bad).isValid).toBe(false);
    });
});

describe('the order of the day a session leaves', () => {
    it('is forgotten when the rest is back in its usual order', () => {
        const source = activePlan([{ id: 'a', day: 'wednesday' }, { id: 'b', day: 'wednesday' }, { id: 'c', day: 'wednesday' }],
            { assignments: [['a', 2], ['b', 3], ['c', 1]].map(([sessionId, dayOrder]) =>
                ({ sessionId: sessionId as string, date: '2027-01-06', status: 'planned' as const, dayOrder: dayOrder as number })) });
        const assignments = saved(planAthleteMove(source, move('c', '2027-01-06', '2027-01-07'), context(source)));
        expect(assignments.filter(item => item.sessionId !== 'c')).toEqual(
            ['a', 'b'].map(sessionId => ({ sessionId, date: '2027-01-06', status: 'planned' })));
    });
});
