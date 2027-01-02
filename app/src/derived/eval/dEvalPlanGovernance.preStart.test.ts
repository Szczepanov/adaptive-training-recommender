import { describe, expect, it } from 'vitest';
import { createPlanGovernance } from './dEvalPlanGovernance';
import type { DEvalRawPlanRevision } from './dEvalRawLedger';

const revision = (planId: string, number: number, startDate: string, effectiveFrom = startDate): DEvalRawPlanRevision => ({
    planId, revision: number, contentHash: 'h', importedAt: '2027-01-01T08:00:00.000Z',
    horizon: { effectiveFrom, startDate, endDate: '2027-01-17' }, sessions: [],
});

describe('plan governance ahead of a plan start', () => {
    const upcoming = revision('next', 1, '2027-01-04');
    const onSaturday = (_: DEvalRawPlanRevision, date: string) => date === '2027-01-02';

    it('governs only a date its saved placement puts a session on', () => {
        const governance = createPlanGovernance([upcoming], null, onSaturday);
        expect(governance('2027-01-02')?.planId).toBe('next');
        expect(governance('2027-01-03')).toBeNull();
        expect(createPlanGovernance([upcoming])('2027-01-02')).toBeNull();
    });

    it('never displaces a plan that already governs the date, and reads the newest revision only', () => {
        const current = revision('current', 1, '2026-12-28');
        expect(createPlanGovernance([upcoming, current], null, onSaturday)('2027-01-02')?.planId).toBe('current');
        const moved = revision('next', 2, '2027-01-18');
        expect(createPlanGovernance([upcoming, moved], null, onSaturday)('2027-01-02')).toBeNull();
    });
});
