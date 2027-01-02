import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ save: vi.fn(), guard: vi.fn(), activeOn: vi.fn() }));
vi.mock('../firebase', () => ({ getDb: vi.fn(), db: {}, auth: {} }));
vi.mock('../services/externalPlanService', () => ({ externalPlanService: { savePlacement: mocks.save } }));
vi.mock('../planShift/planShiftService', () => ({ movedSessionGuard: mocks.guard }));
vi.mock('../services/activeExternalPlanService', async importOriginal => ({
    ...await importOriginal<typeof import('../services/activeExternalPlanService')>(),
    activeExternalPlanService: { getActivePlanState: mocks.activeOn },
}));

import { resolvePlacement } from '../engine/externalPlacement';
import { refuseTargetDate } from '../planShift/athleteMove';
import { activePlan, context, MONDAY, SATURDAY } from '../planShift/athleteMove.testSupport';
import type { ActiveExternalPlan } from '../services/activeExternalPlanService';
import { datesClosedTo, proposeGovernedReplacement, savePlanPlacement } from './planViewPlacement';

/** Republished before its start: the weeks begin a week early, the revision takes effect on Monday. */
function republished(): ActiveExternalPlan {
    const source = activePlan([{ id: 'a', day: 'monday', week: 2 }]);
    return { ...source, plan: { ...source.plan, startDate: '2026-12-28' },
        header: { ...source.header, startDate: '2026-12-28', supersededFrom: MONDAY } };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.guard.mockResolvedValue('verify');
});

describe('an ungoverned day between a republished start date and its effective date', () => {
    const ungoverned = context(republished()).days.map(day => day.date === SATURDAY ? { date: day.date, active: null } : day);

    it('accepts a move there', () => {
        expect(refuseTargetDate(republished(), SATURDAY, context(republished(), { days: ungoverned }))).toBeNull();
        expect(datesClosedTo(republished(), ungoverned)).not.toContain(SATURDAY);
    });

    it('lets a replacement proposal use it', async () => {
        const friday = activePlan([{ id: 'a', day: 'friday', week: 1 }]);
        const plan = { ...friday.plan, startDate: '2026-12-28' };
        const source: ActiveExternalPlan = { ...friday, plan, placed: resolvePlacement(plan, null),
            header: { ...friday.header, startDate: '2026-12-28', supersededFrom: MONDAY } };
        mocks.activeOn.mockResolvedValue({ status: 'MISSING' });
        const proposal = await proposeGovernedReplacement({ userId: 'athlete-a', source, sessionId: 'a', missedDate: '2027-01-01',
            today: SATURDAY, week: ungoverned, fixedActivities: [] });
        expect(proposal).toMatchObject({ outcome: 'rescheduled', date: SATURDAY });
    });
});

describe('an ungoverned date more than six days before a plan begins', () => {
    const source = republished();
    const tooEarly = '2026-12-28';

    it('is closed to the plan', () => {
        const week = [{ date: tooEarly, active: null }, { date: SATURDAY, active: null }];
        expect(datesClosedTo(source, week)).toEqual([tooEarly]);
    });

    it('is not offered as a replacement, without blaming another plan', async () => {
        const friday = activePlan([{ id: 'a', day: 'friday', week: 1 }]);
        const early: ActiveExternalPlan = { ...friday, header: { ...friday.header, supersededFrom: '2027-01-11' } };
        mocks.activeOn.mockResolvedValue({ status: 'MISSING' });
        const proposal = await proposeGovernedReplacement({ userId: 'athlete-a', source: early, sessionId: 'a', missedDate: '2027-01-01',
            today: SATURDAY, week: [{ date: SATURDAY, active: null }], fixedActivities: [] });
        expect(proposal).toMatchObject({ outcome: 'unresolved',
            rationale: `${MONDAY} is outside the days this plan can use, so this session cannot move there.` });
    });
});

describe('savePlanPlacement over an unreadable overlay', () => {
    it('still guards a move against a started session', async () => {
        const source = { ...activePlan([{ id: 'a', day: 'monday' }]), placementOverlayInvalid: true as const };
        await savePlanPlacement('athlete-a', SATURDAY, source, [], true);
        expect(mocks.save).toHaveBeenCalledWith('athlete-a', expect.any(Object), {}, { verify: 'verify' });
    });
});
