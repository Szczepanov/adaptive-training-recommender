import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ShiftState } from '../../planShift/shiftState';
import { AthletePlan } from './AthletePlan';
import { PlanOverview } from './PlanOverview';
import { PlanRestart } from './PlanRestart';
import { syntheticDraft } from './PlanTestFixtures';

vi.mock('./PlanLoad', () => ({ loadAthletePlan: vi.fn(), openPlan: vi.fn() }));
vi.mock('./PlanRestartFlow', () => ({ runRestart: vi.fn(), confirmDone: vi.fn() }));
vi.mock('../../coaching/planPublishing', () => ({ importPastedPlan: vi.fn(), openNewPlan: vi.fn(), publishPlan: vi.fn() }));
vi.mock('../../planShift/shiftState', () => ({ missedAnswerKey: (id: string, date: string) => `${id}@${date}` }));

describe('AthletePlan', () => {
    it('shows loading before the athlete’s plan arrives', () => {
        const html = renderToStaticMarkup(<AthletePlan athleteId="athlete" athleteName="Athlete A" coachUid="coach"
            today="2027-01-01" onAccessError={vi.fn()} onDirtyChange={vi.fn()} />);

        expect(html).toContain('Loading');
    });

    it('lists the plan by week with dates and statuses, including dates after the last week', () => {
        const { plan } = syntheticDraft();
        const session = plan.sessions[0];
        const state = { active: { plan, placed: [
            { session, date: '2027-01-04', status: 'planned', moved: false },
            { session: { ...session, id: 'late', title: 'Synthetic late' }, date: '2027-01-19', status: 'moved', moved: true },
        ] }, input: { evidence: new Map() } } as unknown as ShiftState;

        const html = renderToStaticMarkup(<PlanOverview state={state} today="2027-01-06" label="Current plan" />);

        expect(html).toContain('Mon 2027-01-04');
        expect(html).toContain('Missed');
        expect(html).toContain('Week 3');
        expect(html).toContain('Moved');
    });

    it('offers a restart date of today or later for a paused plan', () => {
        const html = renderToStaticMarkup(<PlanRestart athleteId="athlete" athleteName="Athlete A" coachUid="coach"
            today="2027-01-01" onSaved={vi.fn()} onAccessError={vi.fn()} />);

        expect(html).toContain('Plan paused, needs you');
        expect(html).toContain('Restart from');
        expect(html).toContain('min="2027-01-01" value="2027-01-01"');
    });
});
