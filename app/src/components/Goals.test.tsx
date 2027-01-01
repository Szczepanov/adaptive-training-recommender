import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Goals } from './Goals';
import { coachMount } from './coaching/CoachRender.testSupport';

vi.mock('react', async original => (await import('./coaching/CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('./useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({
    list: vi.fn(), update: vi.fn(), archive: vi.fn(), pause: vi.fn(), remove: vi.fn(), unreadable: vi.fn(), prefs: vi.fn(), intent: vi.fn(),
}));
vi.mock('../services/goalService', () => ({
    goalService: {
        listGoals: mocks.list, listUnreadableGoalIds: mocks.unreadable, updateGoal: mocks.update, archiveGoal: mocks.archive, pauseGoal: mocks.pause,
        deleteGoal: mocks.remove, createGoal: vi.fn(), reactivateGoal: vi.fn(),
    },
}));
vi.mock('../firebase', () => ({ getDb: () => ({}) }));
vi.mock('../services/preferencesService', async original => ({ ...await original<typeof import('../services/preferencesService')>(), preferencesService: { getPreferences: mocks.prefs } }));
vi.mock('../services/trainingIntentProfileService', () => ({ trainingIntentProfileService: { getProfileState: mocks.intent } }));
vi.mock('../services/metricObservationService', () => ({ metricObservationService: {} }));
vi.mock('../services/assessmentAttemptService', () => ({ assessmentAttemptService: {} }));

const goal = (status: string) => ({ id: 'g1', title: 'Squat goal', status, category: 'short-term', domain: 'strength', priority: 3 });
const onAccessError = vi.fn();
const coach = { coachUid: 'coach-1', onAccessError };

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    mocks.list.mockResolvedValue([goal('active')]);
    mocks.unreadable.mockResolvedValue([]);
    mocks.prefs.mockResolvedValue(null);
    mocks.intent.mockResolvedValue({ status: 'MISSING' });
});
afterEach(() => vi.unstubAllGlobals());

describe('Goals', () => {
    it('writes as the owner without attribution', async () => {
        const screen = await coachMount(<Goals userId="athlete-1" />);
        await screen.click('Pause');
        expect(mocks.pause).toHaveBeenCalledWith('athlete-1', 'g1');
        expect(mocks.intent).toHaveBeenCalled();
    });

    it('attributes every coach write and skips the owner-only profile', async () => {
        const screen = await coachMount(<Goals userId="athlete-1" coach={coach} />);
        expect(mocks.intent).not.toHaveBeenCalled();
        await screen.click('Pause');
        await screen.click('Archive');
        expect(mocks.update).toHaveBeenCalledWith('athlete-1', 'g1', { status: 'paused' }, expect.objectContaining({ coachUid: 'coach-1', area: 'goals' }));
        expect(mocks.archive).toHaveBeenCalledWith('athlete-1', 'g1', expect.objectContaining({ area: 'goals' }));
        expect(mocks.update.mock.calls[0][3].changeId).not.toBe(mocks.archive.mock.calls[0][2].changeId);
    });

    it('lets the owner delete goals that cannot be read, after asking', async () => {
        mocks.unreadable.mockResolvedValueOnce(['bad-1']);
        const screen = await coachMount(<Goals userId="athlete-1" />);
        await screen.click('Delete unreadable goal');
        expect(mocks.remove).not.toHaveBeenCalled();
        await screen.click('Delete');
        expect(mocks.remove.mock.calls).toEqual([['athlete-1', 'bad-1']]);
        expect(screen.text()).not.toContain('cannot be read');
    });

    it('leaves out maxes it cannot read instead of failing', async () => {
        mocks.list.mockResolvedValue([{ ...goal('active'), performanceTarget: { kind: 'performance_metric', metricId: 'strength_1rm_kg',
            subjectRef: { kind: 'exercise', exerciseId: 'conventional_deadlift' }, targetValue: 220 } }]);
        mocks.prefs.mockResolvedValue({ userId: 'athlete-1', performanceProfile: { strength: { estimated1RmKg: { conventional_deadlift: 'junk' } } } });
        const screen = await coachMount(<Goals userId="athlete-1" coach={coach} />);
        expect(screen.text()).toContain('Squat goal');
        expect(screen.text()).not.toContain('junk');
    });

    it('does not look for unreadable goals as a coach', async () => {
        await coachMount(<Goals userId="athlete-1" coach={coach} />);
        expect(mocks.unreadable).not.toHaveBeenCalled();
    });

    it('offers no delete to a coach', async () => {
        mocks.list.mockResolvedValue([goal('archived')]);
        const owner = await coachMount(<Goals userId="athlete-1" />);
        await owner.click('Archived');
        expect(owner.button('Delete')).toBeDefined();
        const coached = await coachMount(<Goals userId="athlete-1" coach={coach} />);
        await coached.click('Archived');
        expect(coached.text()).toContain('Squat goal');
        expect(coached.button('Delete')).toBeUndefined();
    });

    it('shows a load failure with retry and reports it', async () => {
        mocks.list.mockRejectedValueOnce(new Error('denied'));
        const screen = await coachMount(<Goals userId="athlete-1" coach={coach} />);
        expect(onAccessError).toHaveBeenCalled();
        expect(screen.text()).not.toContain('No goals yet');
        await screen.click('Retry goals');
        expect(screen.text()).toContain('Squat goal');
    });

    it('disables coach saving while offline', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        const screen = await coachMount(<Goals userId="athlete-1" coach={coach} />);
        expect(screen.button('Pause')?.props.disabled).toBe(true);
        expect(screen.button('+ Add Goal')?.props.disabled).toBe(true);
    });
});
