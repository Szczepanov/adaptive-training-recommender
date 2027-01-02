import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanEditor } from './PlanEditor';
import { syntheticDraft } from './PlanTestFixtures';

vi.mock('../../coaching/planPublishing', () => ({ openNewPlan: vi.fn(), publishPlan: vi.fn() }));

const render = (draft: ReturnType<typeof syntheticDraft> | null) => renderToStaticMarkup(
    <PlanEditor athleteId="athlete" coachUid="coach" today="2027-01-01" initialDraft={draft} onPublished={vi.fn()}
        onClose={vi.fn()} onReload={vi.fn()} onAccessError={vi.fn()} onDirtyChange={vi.fn()} />);

afterEach(() => vi.unstubAllGlobals());

describe('PlanEditor', () => {
    it('asks for a title, a Monday and a number of weeks for a new plan', () => {
        const html = render(null);

        expect(html).toContain('Plan title');
        expect(html).toContain('value="2027-01-04"');
        expect(html).toContain('max="26"');
    });

    it('shows the weeks with session actions and publishing', () => {
        const html = render(syntheticDraft());

        expect(html).toContain('Mon 2027-01-04');
        expect(html).toContain('aria-label="Edit Synthetic squat"');
        expect(html).toContain('aria-label="Remove Synthetic squat"');
        expect(html).toContain('Copy week 1 to week');
        expect(html).toContain('Publish');
    });

    it('lets a locked session only be copied', () => {
        const draft = syntheticDraft();
        const id = draft.plan.sessions[0].id;
        const html = render({ ...draft, locked: new Set([id]), completed: new Set([id]) });

        expect(html).toContain('Done, cannot be changed');
        expect(html).toContain('aria-label="Copy Synthetic squat"');
        expect(html).not.toContain('aria-label="Edit Synthetic squat"');
        expect(html).not.toContain('aria-label="Move Synthetic squat"');
        expect(html).not.toContain('aria-label="Remove Synthetic squat"');
    });

    it('states laid-out sessions, warns about ones left behind and offers no early adds', () => {
        const draft = syntheticDraft({ effectiveFrom: '2027-01-05' });
        const id = draft.plan.sessions[0].id;
        const html = render({ ...draft, laidOut: [id], leftBehind: [id] });

        expect(html).toContain('Missed sessions were given new dates: Synthetic squat');
        expect(html).toContain('still on a past date');
        expect(html).toContain('move or remove it');
        expect(html).not.toContain('Add session on Mon 2027-01-04');
        expect(html).toContain('Add session on Tue 2027-01-05');
    });

    it('says the first day the athlete sees, not an effective date before the plan starts', () => {
        expect(render(syntheticDraft({ effectiveFrom: '2027-01-01' }))).toContain('Starts for the athlete on Mon 2027-01-04.');
    });

    it('names sessions that had no free day', () => {
        expect(render(syntheticDraft({ unplaced: ['Synthetic row'] }))).toContain('not in this version: Synthetic row');
    });

    it('warns only when publishing would replace a different plan', () => {
        const { startDate } = syntheticDraft().plan;
        expect(render(syntheticDraft({ otherPlanFrom: startDate }))).toContain(`Another plan starts on ${startDate}`);
        expect(render(syntheticDraft({ otherPlanFrom: '2099-01-01' }))).not.toContain('Another plan starts');
    });

    it('disables publishing while offline', () => {
        vi.stubGlobal('navigator', { onLine: false });
        const html = render(syntheticDraft());

        expect(html).toContain('You are offline. Saving is disabled.');
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Publish<\/button>/);
    });
});
