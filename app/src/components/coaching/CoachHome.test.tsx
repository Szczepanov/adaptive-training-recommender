import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoachHome } from './CoachHome';
import { coachMount } from './CoachRender.testSupport';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({ buildRoster: vi.fn(), createInvite: vi.fn(), cancelInvite: vi.fn(), writeText: vi.fn() }));
vi.mock('../../coaching/rosterService', () => ({ buildRoster: mocks.buildRoster }));
vi.mock('../../coaching/inviteService', () => ({
    createInvite: mocks.createInvite,
    cancelInvite: mocks.cancelInvite,
    inviteUrl: (code: string, origin: string) => `${origin}/?invite=${code}`,
}));
vi.mock('./AthleteWorkspace', () => ({
    AthleteWorkspace: ({ athleteName, onClose }: { athleteName: string; onClose: () => void }) =>
        <button type="button" onClick={onClose}>Leave {athleteName}</button>,
}));

const stamp = { toDate: () => new Date('2027-01-08T12:00:00Z'), toMillis: () => 0 };

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-06T10:00:00Z'));
    vi.stubGlobal('window', { location: { origin: 'https://app.test' } });
    vi.stubGlobal('navigator', { onLine: true, clipboard: { writeText: mocks.writeText } });
    mocks.buildRoster.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('CoachHome', () => {
    it('shows one line and the invite button without athletes', async () => {
        const screen = await coachMount(<CoachHome userId="coach-1" />);
        expect(screen.text()).toContain('My athletes');
        expect(screen.text()).toContain('No athletes yet.');
        expect(screen.all('button')).toHaveLength(1);
        expect(mocks.buildRoster).toHaveBeenCalledWith('coach-1', '2027-01-06');
    });

    it('describes athlete and invite rows', async () => {
        mocks.buildRoster.mockResolvedValue([
            { kind: 'athlete', athleteId: 'a1', name: 'Athlete A', access: 'active', today: ['Squat strength'], lastTrained: '2027-01-04', missedCount: 1 },
            { kind: 'athlete', athleteId: 'a2', name: 'Athlete B', access: 'active', paused: true },
            { kind: 'athlete', athleteId: 'a3', name: 'Athlete C', access: 'ended' },
            { kind: 'athlete', athleteId: 'a4', name: 'Athlete D', access: 'active', error: 'Could not load their training. Try again.' },
            { kind: 'invite', code: 'c1', expiresAt: stamp, expired: false },
            { kind: 'invite', code: 'c2', expiresAt: stamp, expired: true },
        ]);
        const screen = await coachMount(<CoachHome userId="coach-1" />);
        const text = screen.text();
        for (const line of ['Today: Squat strength', 'Last trained: Mon', 'Missed: 1', 'Plan paused, needs you', 'Access ended',
            'Could not load their training.', 'Waiting, expires 8 Jan', 'Invite expired']) expect(text).toContain(line);
        expect(screen.button('Open Athlete C')).toBeUndefined();
        await screen.click('Copy link');
        expect(mocks.writeText).toHaveBeenCalledWith('https://app.test/?invite=c1');
        await screen.click('Cancel invite');
        expect(mocks.cancelInvite).toHaveBeenCalledWith('c1');
        expect(mocks.buildRoster).toHaveBeenCalledTimes(2);
    });

    it('opens an athlete and reloads the list on return', async () => {
        mocks.buildRoster.mockResolvedValue([{ kind: 'athlete', athleteId: 'a1', name: 'Athlete A', access: 'active' }]);
        const screen = await coachMount(<CoachHome userId="coach-1" />);
        await screen.click('Open Athlete A');
        await screen.click('Leave Athlete A');
        expect(mocks.buildRoster).toHaveBeenCalledTimes(2);
        expect(screen.button('Open Athlete A')).toBeDefined();
    });

    it('creates an invite with the typed name only and shows its link', async () => {
        mocks.createInvite.mockResolvedValue({ code: 'abc', expiresAt: stamp });
        const screen = await coachMount(<CoachHome userId="coach-1" />);
        await screen.click('Invite athlete');
        expect(screen.field('Your name')?.props.value).toBe('');
        expect(screen.field('Your name')?.props.maxLength).toBe(80);
        await screen.change(screen.field('Your name'), 'Coach Example');
        await screen.submit();
        expect(mocks.createInvite).toHaveBeenCalledWith('coach-1', 'Coach Example');
        expect(screen.field('Invite link')?.props.value).toBe('https://app.test/?invite=abc');
        expect(screen.text()).toContain('expires 8 Jan');
    });

    it('shows a load failure with retry', async () => {
        mocks.buildRoster.mockRejectedValueOnce(new Error('boom'));
        const screen = await coachMount(<CoachHome userId="coach-1" />);
        expect(screen.text()).toContain('Could not load your athletes.');
        await screen.click('Retry');
        expect(screen.text()).toContain('No athletes yet.');
    });
});
