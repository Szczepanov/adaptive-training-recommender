import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXTERNAL_PLAN_SCHEMA, type ExternalTrainingPlan } from '../engine/models';
import { PlanPreview } from './ExternalPlanImport';
import { ImportValidationErrors } from './ExternalPlanImportNotices';

const plan: ExternalTrainingPlan = {
    schema: EXTERNAL_PLAN_SCHEMA,
    planId: 'block', revision: 1, title: 'Block', startDate: '2026-08-17', weekCount: 1,
    sessions: [{
        id: 's1', title: 'Ride', priority: 'key',
        placement: { week: 1, preferredDay: 'tuesday', flexibility: 'preferred', ifMissed: 'drop' },
        gating: { modality: 'cycling', intensity: 'easy', durationMin: 45, durationMax: 60, environment: 'either', equipment: [] },
        prescription: { summary: 'Easy ride.' },
    }],
};

function preview(fieldWarnings: string[]): string {
    return renderToStaticMarkup(
        <PlanPreview plan={plan} previous={null} diff={null} today="2026-08-16" effectiveFrom="2026-08-17"
            fieldWarnings={fieldWarnings} onConfirm={() => {}} onCancel={() => {}} />,
    );
}

describe('external plan import notices', () => {
    it('lists blocking errors with their field', () => {
        const html = renderToStaticMarkup(<ImportValidationErrors issues={[{ field: 'sessions[0].load.percent', message: 'needs "percent"' }]} />);
        expect(html).toContain('This plan was not stored');
        expect(html).toContain('<code>sessions[0].load.percent</code>');
        expect(html).toContain('needs &quot;percent&quot;');
    });

    it('shows warnings in the preview without blocking import', () => {
        const html = preview(['Session s1, step a: "weight" is not a recognised field and will be ignored.']);
        expect(html).toContain('Ignored fields');
        expect(html).toContain('is not a recognised field');
        const [button] = html.match(/<button[^>]*>Import this plan<\/button>/) ?? [];
        expect(button).toBeDefined();
        expect(button).not.toContain('disabled');
    });

    it('caps the list and counts the rest', () => {
        const html = preview(Array.from({ length: 13 }, (_, index) => `warning-${index}.`));
        expect(html).toContain('warning-9.');
        expect(html).not.toContain('warning-10.');
        expect(html).toContain('And 3 more.');
    });

    it('renders nothing without warnings', () => {
        expect(preview([])).not.toContain('Ignored fields');
    });
});
