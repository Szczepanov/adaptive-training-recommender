import { describe, expect, it } from 'vitest';
import type { AnyExternalTrainingPlan } from '../sessions/externalPlanV2';
import { datesOf, overlayOf, plus, shiftOn, syntheticPlan, WEEK_START, type SessionSpec } from './planShift.testSupport';

const [MON, TUE, WED, THU, FRI, SAT, SUN] = Array.from({ length: 7 }, (_, i) => plus('2027-01-04', i));
const NEXT_MON = plus(MON, 7);
const abcd: SessionSpec[] = [
    { id: 'A', week: 1, day: 'monday' }, { id: 'B', week: 1, day: 'wednesday' },
    { id: 'C', week: 1, day: 'friday' }, { id: 'D', week: 2, day: 'monday' },
];
const abc = abcd.slice(0, 3);

describe('planShift: design section 6 examples', () => {
    it('any day allowed', () => {
        expect(datesOf(shiftOn(syntheticPlan(abcd), TUE))).toEqual({ A: TUE, B: THU, C: SAT, D: plus(MON, 8) });
    });
    it('Mon/Wed/Fri only', () => {
        expect(datesOf(shiftOn(syntheticPlan(abcd), TUE, { trainingDays: ['monday', 'wednesday', 'friday'] })))
            .toEqual({ A: WED, B: FRI, C: NEXT_MON, D: plus(MON, 9) });
    });
    it('Tuesday is an authored rest day', () => {
        const plan = syntheticPlan(abc, { restDays: [{ id: 'rest', week: 1, day: 'tuesday' }] });
        expect(datesOf(shiftOn(plan, TUE))).toEqual({ A: WED, B: FRI, C: SUN });
    });
    it('A and B both missed', () => {
        expect(datesOf(shiftOn(syntheticPlan(abc), THU))).toEqual({ A: THU, B: SAT, C: NEXT_MON });
    });
    it('consecutive days', () => {
        const plan = syntheticPlan([{ id: 'A', week: 1, day: 'monday' }, { id: 'B', week: 1, day: 'tuesday' }]);
        expect(datesOf(shiftOn(plan, TUE))).toEqual({ A: TUE, B: WED });
    });
});

describe('planShift: what counts as missed', () => {
    it('does nothing when nothing was missed, and never looks at today or before the effective date', () => {
        expect(shiftOn(syntheticPlan(abc), MON)).toEqual({ kind: 'none' });
        expect(shiftOn(syntheticPlan(abc), TUE, { done: { A: 'completed' } })).toEqual({ kind: 'none' });
        expect(shiftOn(syntheticPlan(abc), TUE, { done: { A: 'started' } })).toEqual({ kind: 'none' });
        expect(shiftOn(syntheticPlan(abc), TUE, { effectiveFrom: TUE })).toEqual({ kind: 'none' });
    });
    it('honours a completed status without execution evidence', () => {
        const plan = syntheticPlan(abc);
        expect(shiftOn(plan, TUE, { overlay: overlayOf(plan, [{ sessionId: 'A', date: MON, status: 'completed' }]) })).toEqual({ kind: 'none' });
    });
    it('asks about an unlinked activity instead of moving', () => {
        expect(shiftOn(syntheticPlan(abc), THU, { done: { A: 'possible' } })).toEqual({ kind: 'confirm', sessions: [{ sessionId: 'A', date: MON }] });
    });
    it('moves only the unfinished half of a two-session day', () => {
        const plan = syntheticPlan([{ id: 'A1', week: 1, day: 'monday' }, { id: 'A2', week: 1, day: 'monday' }, { id: 'B', week: 1, day: 'wednesday' }]);
        expect(datesOf(shiftOn(plan, TUE, { done: { A1: 'completed' } }))).toEqual({ A1: MON, A2: TUE, B: THU });
    });
    it('moves a two-session day together', () => {
        const plan = syntheticPlan([{ id: 'A1', week: 1, day: 'monday' }, { id: 'A2', week: 1, day: 'monday' }]);
        expect(datesOf(shiftOn(plan, TUE))).toEqual({ A1: TUE, A2: TUE });
    });
    it('drops a missed `drop` session and leaves the rest alone', () => {
        const plan = syntheticPlan([{ ...abc[0], ifMissed: 'drop' }, abc[1], abc[2]]);
        const result = shiftOn(plan, TUE);
        expect(result).toMatchObject({ kind: 'shift', missedSince: MON });
        expect(datesOf(result)).toEqual({ B: WED, C: FRI });
        expect(result.kind === 'shift' && result.assignments.find(item => item.sessionId === 'A')).toEqual({ sessionId: 'A', date: MON, status: 'dropped' });
    });
    it('leaves a missed fixed session where it was and never lands on an open one', () => {
        const plan = syntheticPlan([{ ...abc[0], flexibility: 'fixed' }, abc[1]]);
        expect(shiftOn(plan, TUE)).toEqual({ kind: 'none' });
        const upcoming = syntheticPlan([abc[0], { id: 'F', week: 1, day: 'tuesday', flexibility: 'fixed' }, abc[2]]);
        expect(datesOf(shiftOn(upcoming, TUE))).toEqual({ A: WED, F: TUE, C: SAT });
    });
    it('skips open fixed activities and days already trained', () => {
        expect(datesOf(shiftOn(syntheticPlan(abc), TUE, { blockedDates: new Set([TUE]) })).A).toBe(WED);
        const plan = syntheticPlan([abc[0], { id: 'X', week: 1, day: 'tuesday' }, abc[2]]);
        expect(datesOf(shiftOn(plan, TUE, { done: { X: 'completed' } }))).toEqual({ A: WED, X: TUE, C: SAT });
    });
    it('keeps dropped and superseded sessions as they are', () => {
        const plan = syntheticPlan(abc);
        const overlay = overlayOf(plan, [{ sessionId: 'B', date: WED, status: 'dropped', reason: null }, { sessionId: 'C', date: FRI, status: 'superseded' }]);
        const result = shiftOn(plan, TUE, { overlay });
        expect(result.kind === 'shift' && result.assignments).toEqual([
            { sessionId: 'B', date: WED, status: 'dropped', reason: null }, { sessionId: 'C', date: FRI, status: 'superseded' },
            { sessionId: 'A', date: TUE, status: 'moved', movedFrom: MON },
        ]);
    });
    it('works for a revision that took effect mid-week', () => {
        expect(datesOf(shiftOn(syntheticPlan(abcd), SAT, { effectiveFrom: THU }))).toEqual({ C: SAT, D: plus(MON, 8) });
    });
});

describe('planShift: pins and repeat runs', () => {
    it('pins unmoved sessions with their own status and is idempotent', () => {
        const plan = syntheticPlan([...abc, { id: 'Z', week: 4, day: 'monday', flexibility: 'fixed' }]);
        const result = shiftOn(plan, TUE);
        if (result.kind !== 'shift') throw new Error('expected shift');
        expect(result.assignments.find(item => item.sessionId === 'Z')).toEqual({ sessionId: 'Z', date: plus(MON, 21), status: 'planned' });
        expect(result.assignments.find(item => item.sessionId === 'A')).toEqual({ sessionId: 'A', date: TUE, status: 'moved', movedFrom: MON });
        expect(shiftOn(plan, TUE, { overlay: overlayOf(plan, result.assignments), previousMissedSince: result.missedSince })).toEqual({ kind: 'none' });
    });
});

describe('planShift: when it stops', () => {
    it('long gap: day 6 moves, day 7 pauses, a restart ignores it', () => {
        const plan = syntheticPlan(abc);
        expect(shiftOn(plan, plus(MON, 6)).kind).toBe('shift');
        expect(shiftOn(plan, plus(MON, 7))).toEqual({ kind: 'paused', reason: 'long_gap', missedSince: MON });
        expect(datesOf(shiftOn(plan, plus(MON, 7), { startOn: plus(MON, 9) }))).toEqual({ A: plus(MON, 9), B: plus(MON, 11), C: plus(MON, 13) });
    });
    it('missing a session every day still reaches the long-gap stop', () => {
        const plan = syntheticPlan(abc);
        let overlay = null as ReturnType<typeof overlayOf> | null;
        let previousMissedSince: string | null = null;
        for (let day = 1; day <= 6; day += 1) {
            const result = shiftOn(plan, plus(MON, day), { overlay, previousMissedSince });
            if (result.kind !== 'shift') throw new Error(`day ${day}: ${result.kind}`);
            expect(result.missedSince).toBe(MON);
            overlay = overlayOf(plan, result.assignments);
            previousMissedSince = result.missedSince;
        }
        expect(shiftOn(plan, plus(MON, 7), { overlay, previousMissedSince })).toEqual({ kind: 'paused', reason: 'long_gap', missedSince: MON });
    });
    it('a completed session on or after missedSince ends the run', () => {
        const plan = syntheticPlan(abcd);
        const overlay = overlayOf(plan, [{ sessionId: 'A', date: TUE, status: 'moved', movedFrom: MON }, { sessionId: 'B', date: plus(MON, 8), status: 'moved' },
            { sessionId: 'C', date: plus(MON, 10), status: 'moved' }, { sessionId: 'D', date: plus(MON, 14), status: 'moved' }]);
        const result = shiftOn(plan, plus(MON, 9), { overlay, previousMissedSince: MON, done: { A: 'completed' } });
        expect(result).toMatchObject({ kind: 'shift', missedSince: plus(MON, 8) });
        expect(shiftOn(plan, plus(MON, 9), { overlay, previousMissedSince: MON, done: { A: 'started' } })).toMatchObject({ kind: 'paused', reason: 'long_gap' });
    });
    it('pauses before pushing a session onto or past an event', () => {
        const event: SessionSpec = { id: 'E', week: 1, day: 'saturday', flexibility: 'fixed', isEvent: true };
        expect(shiftOn(syntheticPlan([abc[0], abc[2], event]), WED)).toMatchObject({ kind: 'paused', reason: 'event' });
        expect(datesOf(shiftOn(syntheticPlan([abc[0], event]), FRI))).toEqual({ A: FRI, E: SAT });
        // Sessions authored after the event are free to move.
        expect(datesOf(shiftOn(syntheticPlan([{ ...event, day: 'monday' }, abc[1]]), THU))).toEqual({ E: MON, B: THU });
    });
    it('no room: 14 days past the last week is allowed, 15 is not', () => {
        const last = (day: SessionSpec['day']) => syntheticPlan([{ id: 'A', week: 1, day }], { weekCount: 1 });
        const open = plus(SUN, 14);
        expect(datesOf(shiftOn(last('sunday'), NEXT_MON, { startOn: open }))).toEqual({ A: open });
        expect(shiftOn(last('sunday'), NEXT_MON, { startOn: plus(open, 1) })).toEqual({ kind: 'paused', reason: 'no_room', missedSince: SUN });
    });
    it('no room: never lands on a date a later revision governs', () => {
        expect(shiftOn(syntheticPlan(abc), TUE, { nextEffectiveFrom: SAT })).toMatchObject({ kind: 'paused', reason: 'no_room' });
        expect(shiftOn(syntheticPlan(abc), TUE, { nextEffectiveFrom: SUN }).kind).toBe('shift');
    });
    it('leaves sessions the later revision already governs out of the move', () => {
        const plan = syntheticPlan([...abcd, { id: 'E', week: 3, day: 'monday' }]);
        const result = shiftOn(plan, TUE, { nextEffectiveFrom: plus(MON, 14) });
        expect(datesOf(result)).toEqual({ A: TUE, B: THU, C: SAT, D: plus(MON, 8) });
        expect(shiftOn(plan, TUE, { nextEffectiveFrom: plus(MON, 8) })).toMatchObject({ kind: 'paused', reason: 'no_room' });
    });
});

describe('planShift: daylight saving weeks', () => {
    it.each([['2027-03-22', 'March'], ['2027-10-25', 'October']])('keeps calendar arithmetic in the week of %s (%s)', monday => {
        const plan = syntheticPlan([{ id: 'A', week: 1, day: 'friday' }, { id: 'B', week: 1, day: 'sunday' }, { id: 'C', week: 2, day: 'tuesday' }], { startDate: monday });
        expect(datesOf(shiftOn(plan, plus(monday, 5)))).toEqual({ A: plus(monday, 5), B: plus(monday, 7), C: plus(monday, 9) });
    });
});

describe('planShift and the order of a day', () => {
    const plan = syntheticPlan([{ id: 'a', week: 1, day: 'monday' }, { id: 'b', week: 1, day: 'monday' }]);
    const ordered = overlayOf(plan, [{ sessionId: 'a', date: WEEK_START, status: 'planned', dayOrder: 2 },
        { sessionId: 'b', date: WEEK_START, status: 'planned', dayOrder: 1 }]);
    const ordersOf = (result: ReturnType<typeof shiftOn>) => result.kind === 'shift'
        ? Object.fromEntries(result.assignments.map(item => [item.sessionId, item.dayOrder])) : null;

    it('keeps it when the whole day moves together', () => {
        expect(ordersOf(shiftOn(plan, plus(WEEK_START, 1), { overlay: ordered }))).toEqual({ a: 2, b: 1 });
    });

    it('drops it for a session that moves without the rest of its day', () => {
        const result = shiftOn(plan, plus(WEEK_START, 1), { overlay: ordered, done: { b: 'completed' } });
        // Neither is left with company, so neither needs an order.
        expect(ordersOf(result)).toEqual({ a: undefined, b: undefined });
    });

    const three = (ids: string) => syntheticPlan([...ids].map(id => ({ id, week: 1, day: 'monday' as const,
        ...(id === 'c' ? { ifMissed: 'drop' as const } : {}) })));
    const orderedThree = (plan: AnyExternalTrainingPlan, orders: Record<string, number>) => overlayOf(plan,
        Object.entries(orders).map(([sessionId, dayOrder]) => ({ sessionId, date: WEEK_START, status: 'planned' as const, dayOrder })));

    it('drops it when only one of two is moved and the other is dropped', () => {
        const pair = syntheticPlan([{ id: 'a', week: 1, day: 'monday' }, { id: 'c', week: 1, day: 'monday', ifMissed: 'drop' }]);
        const result = shiftOn(pair, plus(WEEK_START, 1), { overlay: orderedThree(pair, { a: 2, c: 1 }) });
        expect(ordersOf(result)).toEqual({ a: undefined, c: undefined });
    });

    it('keeps it for the two that move on while a third is dropped', () => {
        const plan = three('abc');
        const result = shiftOn(plan, plus(WEEK_START, 1), { overlay: orderedThree(plan, { a: 3, b: 2, c: 1 }) });
        expect(ordersOf(result)).toEqual({ a: 3, b: 2, c: undefined });
    });

    it('drops it when the two that move on are in their usual order', () => {
        const plan = three('abc');
        const result = shiftOn(plan, plus(WEEK_START, 1), { overlay: orderedThree(plan, { a: 2, b: 3, c: 1 }) });
        expect(ordersOf(result)).toEqual({ a: undefined, b: undefined, c: undefined });
    });
});
