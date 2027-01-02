import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { activePlan, SATURDAY } from '../planShift/athleteMove.testSupport';
import { isMovable } from '../planShift/athleteMove';
import { ExternalPlanWeek } from './ExternalPlanWeek';
import type { WeekMoves } from './planWeek/types';

const source = activePlan([{ id: 'z', day: 'monday' }, { id: 'a', day: 'monday' }, { id: 'f', day: 'tuesday', flexibility: 'fixed' }]);
const moves: WeekMoves = {
    canStart: () => true,
    isMovable: item => isMovable(item, SATURDAY), preview: () => ({ kind: 'noop' }), commit: vi.fn(), announce: vi.fn(),
    focusSessionId: null, onFocused: vi.fn(),
};
const render = (clinicalEscalationRequired = false) => renderToStaticMarkup(
    <ExternalPlanWeek userId="u" planTitle="Synthetic block" weekStartDate={SATURDAY} today={SATURDAY} placed={source.placed}
        critique={null} moves={moves} clinicalEscalationRequired={clinicalEscalationRequired}
        onProposeReplacement={vi.fn()} onConfirmReplacement={vi.fn()} onChooseDate={vi.fn()} />,
);

describe('ExternalPlanWeek matrix', () => {
    it('has seven days and as many session rows as the busiest day', () => {
        const html = render();
        expect(html.match(/data-drop-date=/g)).toHaveLength(7);
        expect(html).toContain('--week-rows:2');
    });

    it('tells screen readers the day and the position of each session, in plan order', () => {
        const html = render();
        expect(html).toContain('Monday 4 January, session 1 of 2');
        expect(html).toContain('Monday 4 January, session 2 of 2');
        expect(html).toContain('Tuesday 5 January, session 1 of 1');
        expect(html.indexOf('Session z')).toBeLessThan(html.indexOf('Session a'));
    });

    it('offers Move and a drag handle for movable sessions only', () => {
        const html = render();
        expect(html).toContain('aria-label="Move Session z"');
        expect(html).not.toContain('aria-label="Move Session f"');
        expect(html.match(/title="Drag to move"/g)).toHaveLength(2);
    });

    it('offers no moving while clinical escalation hides the controls', () => {
        const html = render(true);
        expect(html).not.toContain('Drag to move');
        expect(html).not.toContain('Move Session');
        expect(html).toContain('Session z');
    });
});
