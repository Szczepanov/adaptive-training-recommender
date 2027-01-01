import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AthleteWorkspace } from './AthleteWorkspace';
import { coachMount } from './CoachRender.testSupport';
import { nextCoachTab } from './CoachTabs';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({
    getGrantState: vi.fn(), revokeGrant: vi.fn(), release: vi.fn(),
    setup: { mounts: 0, props: null as null | { onAccessError: (e: unknown) => void; onDirtyChange: (dirty: boolean) => void } },
}));
vi.mock('../../coaching/grantService', () => ({ getGrantState: mocks.getGrantState, revokeGrant: mocks.revokeGrant }));
vi.mock('../../services/firestoreReadRetention', () => ({ releaseRetainedReads: mocks.release }));
vi.mock('./AthleteSetup', () => ({
    AthleteSetup: (props: NonNullable<typeof mocks.setup.props>) => { mocks.setup.mounts += 1; mocks.setup.props = props; return <p>setup content</p>; },
}));
vi.mock('./AthleteTraining', () => ({ AthleteTraining: () => <p>training content</p> }));
vi.mock('./AthletePlan', () => ({ AthletePlan: () => <p>plan content</p> }));

const grant = (status: 'active' | 'revoked') => ({ status: 'AVAILABLE', data: { status }, revision: null });
const onClose = vi.fn();
const mount = () => coachMount(<AthleteWorkspace athleteId="a1" athleteName="Athlete A" coachUid="coach-1" onClose={onClose} />);

beforeEach(() => {
    vi.clearAllMocks();
    mocks.setup.mounts = 0;
    mocks.getGrantState.mockResolvedValue(grant('active'));
});

describe('AthleteWorkspace', () => {
    it('checks the grant before mounting anything', async () => {
        mocks.getGrantState.mockResolvedValue({ status: 'MISSING' });
        const screen = await mount();
        expect(mocks.getGrantState).toHaveBeenCalledWith('a1', 'coach-1');
        expect(screen.text()).toContain('Access ended');
        expect(mocks.setup.mounts).toBe(0);
    });

    it('shows the coaching bar and releases retained reads on unmount', async () => {
        const screen = await mount();
        expect(screen.text()).toContain('Coaching: Athlete A');
        expect(screen.text()).toContain('setup content');
        screen.unmount();
        expect(mocks.release).toHaveBeenCalled();
    });

    it('clears the screen on an access error only when the grant is no longer active', async () => {
        const screen = await mount();
        mocks.getGrantState.mockResolvedValueOnce({ status: 'UNAVAILABLE', operation: 'read', retryable: true });
        mocks.setup.props!.onAccessError(new Error('denied'));
        await screen.flush();
        expect(screen.text()).toContain('setup content');
        mocks.getGrantState.mockResolvedValue(grant('revoked'));
        mocks.setup.props!.onAccessError(new Error('denied'));
        await screen.flush();
        expect(screen.text()).toContain('Access ended');
        expect(screen.text()).not.toContain('setup content');
        expect(screen.text()).not.toContain('Athlete A');
    });

    it('switches tabs and asks first when there are unsaved changes', async () => {
        const screen = await mount();
        mocks.setup.props!.onDirtyChange(true);
        await screen.flush();
        await screen.click('Training');
        expect(screen.text()).toContain('Discard changes?');
        expect(screen.text()).toContain('setup content');
        await screen.click('Cancel');
        await screen.click('Back');
        expect(onClose).not.toHaveBeenCalled();
        await screen.click('Cancel');
        await screen.click('Training');
        await screen.click('Discard changes');
        expect(screen.text()).toContain('training content');
    });

    it('revokes the grant only after confirming', async () => {
        const screen = await mount();
        await screen.click('End my access');
        expect(mocks.revokeGrant).not.toHaveBeenCalled();
        await screen.click('End access');
        expect(mocks.revokeGrant).toHaveBeenCalledWith('a1', 'coach-1');
        expect(onClose).toHaveBeenCalled();
    });

    it('moves through tabs with arrow, Home and End keys', () => {
        expect(nextCoachTab('setup', 'ArrowRight')).toBe('plan');
        expect(nextCoachTab('setup', 'ArrowLeft')).toBe('training');
        expect(nextCoachTab('training', 'Home')).toBe('setup');
        expect(nextCoachTab('setup', 'End')).toBe('training');
        expect(nextCoachTab('setup', 'a')).toBeNull();
    });
});
