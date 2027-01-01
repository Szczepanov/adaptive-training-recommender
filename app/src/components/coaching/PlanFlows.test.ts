import { beforeEach, describe, expect, it, vi } from 'vitest';
import { coachingSettingsService } from '../../coaching/coachingSettingsService';
import { openPlanForEditing, publishPlan } from '../../coaching/planPublishing';
import { PlacementChangedError } from '../../planShift/errors';
import { planShiftService } from '../../planShift/planShiftService';
import { PlanRebaseError } from '../../planShift/rebasePlan';
import { decideShift, missedAnswerKey, readShiftState, readUpcomingState } from '../../planShift/shiftState';
import { loadAthletePlan, openPlan } from './PlanLoad';
import { publishDraft } from './PlanPublish';
import { confirmDone, runRestart } from './PlanRestartFlow';
import { syntheticDraft } from './PlanTestFixtures';

vi.mock('../../coaching/planPublishing', async importOriginal => ({
    ...await importOriginal<typeof import('../../coaching/planPublishing')>(), openPlanForEditing: vi.fn(), publishPlan: vi.fn(),
}));
vi.mock('../../planShift/planShiftService', () => ({ planShiftService: { restartPlan: vi.fn(), markDone: vi.fn() } }));
vi.mock('../../planShift/shiftState', async importOriginal => ({
    ...await importOriginal<typeof import('../../planShift/shiftState')>(), readShiftState: vi.fn(), readUpcomingState: vi.fn(), decideShift: vi.fn(),
}));
vi.mock('../../coaching/coachingSettingsService', async importOriginal => ({
    ...await importOriginal<typeof import('../../coaching/coachingSettingsService')>(), coachingSettingsService: { getState: vi.fn() },
}));

const denied = Object.assign(new Error('no'), { code: 'permission-denied' });
const question = { sessionId: 's1', title: 'Synthetic squat', date: '2026-12-30' };

beforeEach(() => vi.resetAllMocks());

describe('publishDraft', () => {
    const publish = () => publishDraft('athlete', '2027-01-01', syntheticDraft(), 'coach');

    it('uses one new plan context for each click', async () => {
        vi.mocked(publishPlan).mockResolvedValue({ kind: 'published', revision: 1 });
        await publish();
        await publish();

        const [first, second] = vi.mocked(publishPlan).mock.calls.map(call => call[3]);
        expect(first).toMatchObject({ coachUid: 'coach', area: 'plan' });
        expect(second.changeId).not.toBe(first.changeId);
    });

    it.each([
        [{ kind: 'changed' }, { kind: 'changed', message: 'The plan changed. Reload and reapply.' }],
        [{ kind: 'started', draft: { effectiveFrom: '2027-01-02' } }, { kind: 'started', draft: { effectiveFrom: '2027-01-02' } }],
        [{ kind: 'invalid', messages: ['sessions: Required', 'plan-changed'] }, { kind: 'error', message: 'The plan cannot be published. sessions: Required; plan changed' }],
        [{ kind: 'failed', isDenied: true }, { kind: 'denied' }],
        [{ kind: 'failed', isDenied: false }, { kind: 'error' }],
    ] as const)('handles %o', async (result, view) => {
        vi.mocked(publishPlan).mockResolvedValue(result as never);

        expect(await publish()).toMatchObject(view);
    });

    it('reports a denial that is thrown', async () => {
        vi.mocked(publishPlan).mockRejectedValue(denied);

        expect(await publish()).toEqual({ kind: 'denied', error: denied });
    });
});

describe('restart', () => {
    const run = () => runRestart('athlete', '2027-01-01', '2027-01-04', 'coach', new Set([missedAnswerKey('s1', '2026-12-30')]));

    it('restarts as the coach and passes the answers on', async () => {
        vi.mocked(planShiftService.restartPlan).mockResolvedValue({ kind: 'shifted' });

        expect(await run()).toMatchObject({ kind: 'done' });
        expect(planShiftService.restartPlan).toHaveBeenCalledWith('athlete', '2027-01-01', '2027-01-04', {
            coach: expect.objectContaining({ coachUid: 'coach', area: 'schedule' }), notDone: new Set(['s1@2026-12-30']),
        });
    });

    it.each([
        [{ kind: 'none' }, 'done'],
        [{ kind: 'not_checked' }, 'message'],
        [{ kind: 'paused', reason: 'event', missedSince: '2026-12-20' }, 'message'],
        [{ kind: 'paused', reason: 'no_room', missedSince: '2026-12-20' }, 'message'],
        [{ kind: 'confirm', sessions: [question] }, 'confirm'],
    ] as const)('shows %o', async (outcome, kind) => {
        vi.mocked(planShiftService.restartPlan).mockResolvedValue(outcome as never);

        expect(await run()).toMatchObject({ kind });
    });

    it('handles a race and a denial', async () => {
        vi.mocked(planShiftService.restartPlan).mockRejectedValueOnce(new PlacementChangedError()).mockRejectedValueOnce(denied);

        expect(await run()).toMatchObject({ kind: 'message', message: 'The plan changed. Try again.' });
        expect(await run()).toMatchObject({ kind: 'denied' });
    });

    it('marks an answered session done for the coach', async () => {
        expect(await confirmDone('athlete', '2027-01-01', question, 'coach')).toBeNull();
        expect(planShiftService.markDone).toHaveBeenCalledWith('athlete', '2027-01-01', 's1', '2026-12-30',
            expect.objectContaining({ area: 'schedule' }));
    });
});

describe('loading', () => {
    const stateOf = (planId: string, supersededFrom: string) =>
        ({ active: { plan: { planId }, header: { startDate: '2026-12-28', supersededFrom } } });

    beforeEach(() => { vi.mocked(readUpcomingState).mockResolvedValue({ kind: 'no_plan' }); });

    it('shows a version or a plan that starts later, and no restart while a newer version waits', async () => {
        vi.mocked(coachingSettingsService.getState).mockResolvedValue({ status: 'AVAILABLE', data: { autoShiftEnabled: true, trainingDays: ['monday'] } } as never);
        vi.mocked(decideShift).mockReturnValue({ kind: 'paused', reason: 'no_room', missedSince: '2026-12-28' });
        vi.mocked(readShiftState).mockResolvedValue({ kind: 'ready', state: stateOf('block', '2026-12-28') } as never);
        vi.mocked(readUpcomingState).mockResolvedValue({ kind: 'ready', state: stateOf('block', '2027-01-02') } as never);
        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ upcoming: { startsOn: '2027-01-02', isNewVersion: true }, paused: null });

        vi.mocked(readUpcomingState).mockResolvedValue({ kind: 'ready', state: stateOf('other', '2027-01-04') } as never);
        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ upcoming: { startsOn: '2027-01-04', isNewVersion: false }, paused: 'no_room' });

        vi.mocked(readShiftState).mockResolvedValue({ kind: 'no_plan' });
        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ state: null, upcoming: { isNewVersion: false }, paused: null });
    });

    const settings = { status: 'AVAILABLE', data: { autoShiftEnabled: true, trainingDays: ['monday'] } };

    it('reports a pause only while automatic shift is on', async () => {
        vi.mocked(readShiftState).mockResolvedValue({ kind: 'ready', state: {} } as never);
        vi.mocked(coachingSettingsService.getState).mockResolvedValueOnce(settings as never).mockResolvedValueOnce({ status: 'MISSING' });
        vi.mocked(decideShift).mockReturnValue({ kind: 'paused', reason: 'long_gap', missedSince: '2026-12-20' });

        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ paused: 'long_gap' });
        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ paused: null });
    });

    it('distinguishes an incomplete read from a denied one', async () => {
        vi.mocked(readShiftState).mockResolvedValue({ kind: 'incomplete' });
        vi.mocked(coachingSettingsService.getState)
            .mockResolvedValueOnce({ status: 'MISSING' })
            .mockResolvedValueOnce({ status: 'UNAVAILABLE', operation: 'read', retryable: false });

        expect(await loadAthletePlan('athlete', '2027-01-01')).toEqual({ kind: 'error' });
        expect(await loadAthletePlan('athlete', '2027-01-01')).toMatchObject({ kind: 'denied' });
    });

    it('shows why a plan cannot be opened', async () => {
        vi.mocked(openPlanForEditing).mockRejectedValue(new PlanRebaseError('too_long',
            'This plan is now longer than 26 weeks. Remove sessions or start a new plan.'));

        expect(await openPlan('athlete', '2027-01-01')).toMatchObject({ kind: 'error', message: expect.stringContaining('26 weeks') });
    });
});
