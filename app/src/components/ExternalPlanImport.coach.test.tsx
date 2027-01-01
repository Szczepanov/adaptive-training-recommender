import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXTERNAL_PLAN_SCHEMA_V5, type ExternalTrainingPlanV5 } from '../sessions/externalPlanV5';
import { ExternalPlanImport, PlanPreview } from './ExternalPlanImport';
import { loadPromptPlanningAuthorityMode } from './externalPlanImportPromptMode';
import { buildAiPromptTemplate } from './externalPlanImportPrompt';
import { importForAthlete } from './coaching/PlanImport';
import { importPastedPlan } from '../coaching/planPublishing';

vi.mock('../coaching/planPublishing', () => ({ importPastedPlan: vi.fn() }));
vi.mock('./externalPlanImportPromptMode', () => ({ loadPromptPlanningAuthorityMode: vi.fn() }));

const plan = {
    schema: EXTERNAL_PLAN_SCHEMA_V5, planId: 'synthetic', revision: 1, title: 'Synthetic block',
    startDate: '2027-01-04', weekCount: 1, restDays: [], sessions: [],
    intentBlocks: [{ id: 'b1', startWeek: 1, startDay: 'monday', endWeek: 1, endDay: 'sunday', objectives: [] }],
} as unknown as ExternalTrainingPlanV5;

const unescape = (html: string) => html.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

describe('ExternalPlanImport for a coach', () => {
    beforeEach(() => vi.clearAllMocks());

    it('uses the ledger prompt without reading the athlete’s preferences', () => {
        const html = renderToStaticMarkup(<ExternalPlanImport userId="athlete" coach={{ coachUid: 'coach' }} />);

        expect(unescape(html)).toContain(buildAiPromptTemplate('ledger'));
        expect(html).not.toMatch(/disabled=""[^>]*>Copy AI prompt template/);
        expect(loadPromptPlanningAuthorityMode).not.toHaveBeenCalled();
    });

    it('says intent blocks are stored but not activated', () => {
        const html = renderToStaticMarkup(
            <PlanPreview plan={plan} previous={null} diff={null} intentBlocksInactive onConfirm={() => {}} onCancel={() => {}} />);

        expect(html).toContain('stored with the plan, not activated');
        expect(html).not.toContain('this import will author');
    });

    it('disables importing with the offline reason', () => {
        const html = renderToStaticMarkup(
            <PlanPreview plan={plan} previous={null} diff={null} saveDisabledReason="You are offline. Saving is disabled."
                today="2027-01-04" onConfirm={() => {}} onCancel={() => {}} />);

        expect(html).toContain('You are offline');
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Import this plan<\/button>/);
    });

    it('stores through the coach path with one plan change context per action', async () => {
        vi.mocked(importPastedPlan).mockResolvedValue({ kind: 'started', effectiveFrom: '2027-01-02' });

        const outcome = await importForAthlete('athlete', '2027-01-01', plan, '2027-01-01', 'coach');

        expect(outcome).toEqual({ kind: 'started', effectiveFrom: '2027-01-02' });
        expect(importPastedPlan).toHaveBeenCalledTimes(1);
        expect(importPastedPlan).toHaveBeenCalledWith('athlete', '2027-01-01', plan, '2027-01-01',
            expect.objectContaining({ coachUid: 'coach', area: 'plan', summary: 'Imported plan "Synthetic block" (revision 1)' }));
    });
});
