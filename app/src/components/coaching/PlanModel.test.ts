import { describe, expect, it } from 'vitest';
import { addSession, emptyPlan } from '../../coaching/planDraft';
import type { EditablePlan } from '../../coaching/planPublishing';
import { initialBlocks } from '../session/SessionDefinitionForm';
import { copyWeekFrom, copyWeekTargets, earliestDate, flaggedSessions, newPlanError, nextMonday, planWeeks } from './PlanModel';
import { composeDefinition, sessionInput, sessionValues } from './PlanSessionDraft';
import { syntheticDraft } from './PlanTestFixtures';

describe('plan view rules', () => {
    it('lists every week by day with its sessions', () => {
        const weeks = planWeeks(syntheticDraft().plan);

        expect(weeks).toHaveLength(2);
        expect(weeks[0].days[0].date).toBe('2027-01-04');
        expect(weeks[0].days[0].sessions.map(item => item.title)).toEqual(['Synthetic squat']);
    });

    it('allows no date before the effective date or the plan start', () => {
        expect(earliestDate(syntheticDraft({ effectiveFrom: '2027-01-06' }))).toBe('2027-01-06');
        expect(earliestDate(syntheticDraft({ effectiveFrom: '2027-01-01' }))).toBe('2027-01-04');
    });

    it('flags changeable sessions left before the effective date, but not locked ones', () => {
        const draft = syntheticDraft({ effectiveFrom: '2027-01-05' });
        expect(flaggedSessions(draft)).toHaveLength(1);
        expect(flaggedSessions({ ...draft, locked: new Set([draft.plan.sessions[0].id]) })).toHaveLength(0);
    });

    it('copies a week forward and refuses copies before the earliest date', () => {
        const draft = syntheticDraft();
        expect(copyWeekTargets(draft.plan, 1)).toEqual([2, 3]);
        expect(copyWeekFrom(draft, 1, 3).sessions).toHaveLength(2);
        const later: EditablePlan = { ...draft, effectiveFrom: '2027-01-12' };
        expect(() => copyWeekFrom(later, 1, 2)).toThrow('before 2027-01-12');
        expect(draft.plan.sessions).toHaveLength(1);
    });

    it('requires a title, a Monday, 1-26 weeks and a plan that is not over', () => {
        const valid = { title: 'Block', startDate: '2027-01-04', weekCount: 4 };
        expect(newPlanError(valid, '2027-01-01')).toBeNull();
        expect(newPlanError({ ...valid, title: ' ' }, '2027-01-01')).toContain('title');
        expect(newPlanError({ ...valid, startDate: '2027-01-05' }, '2027-01-01')).toContain('Monday');
        expect(newPlanError({ ...valid, weekCount: 27 }, '2027-01-01')).toContain('26');
        expect(newPlanError({ ...valid, startDate: '2026-11-02' }, '2027-01-01')).toContain('over');
        expect(nextMonday('2027-01-01')).toBe('2027-01-04');
    });
});

describe('session dialog values', () => {
    const plan = emptyPlan({ title: 'Block', startDate: '2027-01-04', weekCount: 2 });
    const blank = sessionValues(plan, null, '2027-01-05');
    const filled = { ...blank, sport: 'running' as const, fields: { ...blank.fields, title: 'Easy run', blocks: initialBlocks() } };

    it('turns the form into a valid session with the sport as its modality', () => {
        const result = sessionInput(filled, blank, undefined, '2027-01-04');

        expect(result).toHaveProperty('input.definition.dominantModality', 'running');
        expect(result).toHaveProperty('input.definition.duration', { min: 45, max: 60 });
        expect('input' in result && addSession(plan, result.input).sessions).toHaveLength(1);
    });

    it('rejects a missing title, an early date and a reversed duration', () => {
        expect(sessionInput(blank, blank, undefined, '2027-01-04')).toHaveProperty('error');
        expect(sessionInput(filled, blank, undefined, '2027-01-06')).toHaveProperty('error', 'Choose a date on or after 2027-01-06.');
        expect(sessionInput({ ...filled, durationMax: 10 }, blank, undefined, '2027-01-04')).toHaveProperty('error');
    });

    it('keeps an unchanged stored definition as it is', () => {
        const draft = syntheticDraft();
        const session = draft.plan.sessions[0];
        const values = sessionValues(draft.plan, session, '2027-01-04');

        expect(composeDefinition(values, values, session.definition)).toBe(session.definition);
        const renamed = { ...values, fields: { ...values.fields, title: 'Renamed' } };
        expect(composeDefinition(renamed, values, session.definition)).toMatchObject({ id: session.definition.id, title: 'Renamed' });
    });
});
