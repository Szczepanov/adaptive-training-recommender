import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InviteError } from '../../coaching/inviteService';
import { InviteConsent } from './InviteConsent';
import { coachMount } from './CoachRender.testSupport';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({ readInvite: vi.fn(), acceptInvite: vi.fn() }));
vi.mock('../../coaching/inviteService', async original => ({
    ...await original<typeof import('../../coaching/inviteService')>(),
    readInvite: mocks.readInvite, acceptInvite: mocks.acceptInvite,
}));

const invite = (over: object = {}) => ({
    status: 'AVAILABLE', revision: null,
    data: { coachUid: 'coach-1', coachName: 'Coach Example', status: 'open', expiresAt: { toMillis: () => Date.now() + 60_000 }, ...over },
});
const onDone = vi.fn();
const mount = () => coachMount(<InviteConsent userId="athlete-1" code="abc" onDone={onDone} />);

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    mocks.readInvite.mockResolvedValue(invite());
});
afterEach(() => vi.unstubAllGlobals());

describe('InviteConsent', () => {
    it('shows the version 1 consent text verbatim', async () => {
        const text = (await mount()).text().replace(/\s+/g, ' ');
        for (const sentence of [
            'Coach Example wants to coach you.',
            'They can see your plan, logged training, goals, maxes, body measurements, nutrition, check-ins (including illness, pain and injury answers) and synced recovery data.',
            'They can change your plan, goals, maxes, training setup and schedule, without asking each time.',
            'They cannot change what you logged, your password or your device connections.',
            'You can remove access at any time. They may keep what they have already seen or copied.',
        ]) expect(text).toContain(sentence);
    });

    it('needs a name, then accepts', async () => {
        const screen = await mount();
        expect(screen.button('Accept')?.props.disabled).toBe(true);
        await screen.change(screen.field('The name your coach will see'), 'Athlete A');
        await screen.submit();
        expect(mocks.acceptInvite).toHaveBeenCalledWith('athlete-1', 'abc', 'Athlete A');
        expect(onDone).toHaveBeenCalledWith('accepted');
    });

    it('declines without writing', async () => {
        const screen = await mount();
        await screen.click('Decline');
        expect(onDone).toHaveBeenCalledWith('declined');
        expect(mocks.acceptInvite).not.toHaveBeenCalled();
    });

    it.each([
        [{ status: 'MISSING' }, 'does not work'],
        [invite({ status: 'accepted' }), 'already been used'],
        [invite({ status: 'cancelled' }), 'was cancelled'],
        [invite({ expiresAt: { toMillis: () => 0 } }), 'has expired'],
        [invite({ coachUid: 'athlete-1' }), 'your own invite'],
        [{ status: 'UNAVAILABLE', operation: 'read', retryable: false }, 'already used or cannot be accepted'],
    ])('explains a dead invite and offers a way on', async (state, message) => {
        mocks.readInvite.mockResolvedValue(state);
        const screen = await mount();
        expect(screen.text()).toContain(message);
        await screen.click('Continue');
        expect(onDone).toHaveBeenCalledWith('declined');
    });

    it('offers retry when the server cannot be reached', async () => {
        mocks.readInvite.mockResolvedValueOnce({ status: 'UNAVAILABLE', operation: 'read', retryable: true });
        const screen = await mount();
        await screen.click('Retry');
        expect(screen.text()).toContain('wants to coach you');
    });

    it('reports an existing grant found on accept', async () => {
        mocks.acceptInvite.mockRejectedValue(new InviteError('already_active'));
        const screen = await mount();
        await screen.change(screen.field('The name your coach will see'), 'Athlete A');
        await screen.submit();
        expect(screen.text()).toContain('already has access');
    });

    it('disables accepting while offline', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        const screen = await mount();
        await screen.change(screen.field('The name your coach will see'), 'Athlete A');
        expect(screen.button('Accept')?.props.disabled).toBe(true);
    });
});
