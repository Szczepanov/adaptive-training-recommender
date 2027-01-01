import { describe, expect, it } from 'vitest';
import { executablePlan, executableSession } from '../planShift/executablePlan.testSupport';
import { validateExternalPlanImport } from '../sessions/externalPlanValidation';
import type { ExternalTrainingPlanV6 } from '../sessions/externalPlanV6';
import { addSession, copySession, copyWeek, emptyPlan, moveSession, removeSession, sessionDate, updateSession, type DraftSessionInput } from './planDraft';

const MON = '2027-01-04';
const base = executableSession('a', 1, 'monday');
const input = (overrides: Partial<DraftSessionInput> = {}): DraftSessionInput => ({
    title: ' Squat ', date: '2027-01-06', priority: 'key', sport: 'strength', intensity: 'moderate', durationMin: 40, durationMax: 60,
    definition: base.definition, ...overrides });
const dates = (plan: ExternalTrainingPlanV6) => plan.sessions.map(item => sessionDate(plan, item));
const expectValid = (plan: ExternalTrainingPlanV6) => {
    const result = validateExternalPlanImport(plan);
    expect(result.errors).toEqual([]);
};

describe('plan draft', () => {
    it('builds an importable plan from nothing', () => {
        const plan = addSession(emptyPlan({ title: ' Block ', startDate: MON, weekCount: 4 }), input());
        expect(plan).toMatchObject({ title: 'Block', revision: 1, weekCount: 4 });
        expect(plan.sessions[0]).toMatchObject({ title: 'Squat', placement: { week: 1, preferredDay: 'wednesday', flexibility: 'preferred', ifMissed: 'carry_forward' } });
        expectValid(plan);
    });

    it('edits what the form shows and keeps the rest', () => {
        const plan = executablePlan([executableSession('a', 1, 'monday', { scaling: { reducible: true, reducedSummary: 'Less', reducedDefinition: base.definition } })]);
        const sameContent = updateSession(plan, 'a', input({ durationMax: 50 }));
        expect(sameContent.sessions[0]).toMatchObject({ id: 'a', scaling: { reducible: true }, gating: { durationMax: 50, equipment: [] } });
        const edited = updateSession(plan, 'a', input({ definition: { ...base.definition, summary: 'New content' } as never }));
        expect(edited.sessions[0].scaling).toBeUndefined();
        expectValid(edited);
    });

    it('moves, copies and removes without changing the original', () => {
        const plan = executablePlan([base, executableSession('b', 1, 'friday')]);
        const snapshot = structuredClone(plan);
        expect(dates(moveSession(plan, 'a', '2027-01-07'))).toEqual(['2027-01-07', '2027-01-08']);
        const copied = copySession(plan, 'a', '2027-01-09');
        expect(new Set(copied.sessions.map(item => item.id)).size).toBe(3);
        expect(removeSession(plan, 'a').sessions.map(item => item.id)).toEqual(['b']);
        expect(plan).toEqual(snapshot);
        expectValid(copied);
    });

    it('copies a week with its weekdays, and extends the plan when needed', () => {
        const plan = executablePlan([base, executableSession('b', 1, 'friday')], { weekCount: 1 });
        const next = copyWeek(plan, 1, 2);
        expect(next.weekCount).toBe(2);
        expect(dates(next)).toEqual([MON, '2027-01-08', '2027-01-11', '2027-01-15']);
        expectValid(next);
    });

    it('a changed bundle loses its shared windows, and an intact one keeps them', () => {
        const member = (id: string, order: number) => executableSession(id, 1, 'monday', { intraday: { bundleId: 'x', order } });
        const plan = executablePlan([member('a', 1), member('b', 2)]);
        expect(moveSession(plan, 'a', '2027-01-07').sessions.every(item => !item.intraday)).toBe(true);
        expect(removeSession(plan, 'a').sessions[0].intraday).toBeUndefined();
        expect(updateSession(plan, 'a', input({ date: MON })).sessions.every(item => item.intraday)).toBe(true);
        expect(copySession(plan, 'a', '2027-01-07').sessions[2].intraday).toBeUndefined();
    });

    it('refuses dates outside 26 weeks', () => {
        const plan = executablePlan([base], { weekCount: 26 });
        expect(() => copyWeek(plan, 1, 27)).toThrow('longer than 26 weeks');
        expect(() => moveSession(plan, 'a', '2027-01-03')).toThrow('before the plan starts');
    });
});
