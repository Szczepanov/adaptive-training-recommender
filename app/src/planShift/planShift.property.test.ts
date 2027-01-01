import { describe, expect, it } from 'vitest';
import { occupiesDate } from '../engine/externalPlacement';
import { DAYS, inputFor, plus, syntheticPlan, WEEK_START, type SessionSpec } from './planShift.testSupport';
import { planShift, type ShiftEvidence } from './planShift';

/** Deterministic generator: a failure names its seed and reproduces exactly. */
function randomFrom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
        return state / 4_294_967_296;
    };
}

describe('planShift properties over generated plans', () => {
    it('keeps order, dates, blocked days and content for 1,500 plans', () => {
        let shifts = 0;
        for (let seed = 1; seed <= 1500; seed += 1) {
            const next = randomFrom(seed);
            const int = (max: number) => Math.floor(next() * max);
            const restDay = DAYS[int(7)];
            const specs: SessionSpec[] = Array.from({ length: 2 + int(10) }, (_, index) => {
                const day = DAYS[int(7)];
                const fixed = day !== restDay && next() < 0.15;
                return { id: `s${String(index).padStart(2, '0')}`, week: 1 + int(3), day, flexibility: fixed ? 'fixed' : 'preferred',
                    ifMissed: next() < 0.15 ? 'drop' : 'carry_forward' };
            });
            const plan = syntheticPlan(specs, { weekCount: 3, restDays: next() < 0.5 ? [{ id: 'r', week: 1 + int(3), day: restDay }] : [] });
            const content = JSON.stringify(plan);
            const today = plus(WEEK_START, 1 + int(16));
            const trainingDays = next() < 0.5 ? DAYS : DAYS.filter(() => next() < 0.6).concat('friday');
            const done: Record<string, ShiftEvidence> = Object.fromEntries(specs.filter(() => next() < 0.35)
                .map(spec => [spec.id, next() < 0.5 ? 'completed' as const : 'started' as const]));
            const blockedDates = new Set([plus(WEEK_START, int(28)), plus(WEEK_START, int(28))]);
            const nextEffectiveFrom = next() < 0.3 ? plus(today, 3 + int(12)) : null;
            const input = inputFor(plan, today, { trainingDays, done, blockedDates, nextEffectiveFrom });
            const result = planShift(input);
            const label = `seed ${seed}`;
            expect(JSON.stringify(plan), label).toBe(content);
            if (result.kind !== 'shift') continue;
            shifts += 1;

            const before = new Map(input.placed.map(item => [item.session.id, item]));
            const after = new Map(result.assignments.map(item => [item.sessionId, item]));
            expect(after.size, label).toBe(result.assignments.length);
            const governed = input.placed.filter(item => nextEffectiveFrom === null || item.date < nextEffectiveFrom).map(item => item.session.id);
            expect([...after.keys()].sort(), label).toEqual(governed.sort());
            const restDates = new Set((plan as { restDays: { week: number; day: typeof DAYS[number] }[] }).restDays
                .map(rest => plus(WEEK_START, (rest.week - 1) * 7 + DAYS.indexOf(rest.day))));
            const moved = [...after.values()].filter(item => item.date !== before.get(item.sessionId)!.date);
            for (const item of moved) {
                const original = before.get(item.sessionId)!;
                expect(item.date > original.date && item.date >= today, `${label}: ${item.sessionId} moved earlier`).toBe(true);
                expect(original.session.placement.flexibility, label).not.toBe('fixed');
                expect(blockedDates.has(item.date) || restDates.has(item.date), `${label}: blocked date`).toBe(false);
                expect(trainingDays.includes(DAYS[(new Date(`${item.date}T12:00:00Z`).getUTCDay() + 6) % 7]), `${label}: day`).toBe(true);
                expect(done[item.sessionId], label).toBeUndefined();
                expect(nextEffectiveFrom === null || item.date < nextEffectiveFrom, `${label}: later revision`).toBe(true);
            }
            const movable = [...after.values()].filter(item => occupiesDate(item.status) && !done[item.sessionId]
                && before.get(item.sessionId)!.session.placement.flexibility !== 'fixed');
            for (const left of movable) for (const right of movable) {
                const [a, b] = [before.get(left.sessionId)!.date, before.get(right.sessionId)!.date];
                if (a < b) expect(left.date < right.date, `${label}: order ${left.sessionId}/${right.sessionId}`).toBe(true);
                if (a === b) expect(left.date, `${label}: group`).toBe(right.date);
            }
        }
        expect(shifts).toBeGreaterThan(300);
    });
});
