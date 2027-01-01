import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoachAccessSection } from './CoachAccessSection';
import { coachMount } from './CoachRender.testSupport';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({ grants: vi.fn(), changes: vi.fn(), revoke: vi.fn(), getCoaching: vi.fn(), saveCoaching: vi.fn() }));
vi.mock('../../coaching/grantService', () => ({ listActiveGrants: mocks.grants, listRecentChanges: mocks.changes, revokeGrant: mocks.revoke }));
vi.mock('../../coaching/coachingSettingsService', async original => ({
    ...await original<typeof import('../../coaching/coachingSettingsService')>(),
    coachingSettingsService: { getState: mocks.getCoaching, save: mocks.saveCoaching },
}));

const available = <T,>(data: T) => ({ status: 'AVAILABLE', data, revision: null });
const mount = () => coachMount(<CoachAccessSection userId="athlete-1" />);

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    mocks.grants.mockResolvedValue(available([{ coachUid: 'coach-1', coachName: 'Coach Example' }]));
    mocks.changes.mockResolvedValue(available([{ id: 'c1', summary: 'Added a goal', area: 'goals', createdAt: { toDate: () => new Date('2027-01-05T10:00:00Z') } }]));
    mocks.getCoaching.mockResolvedValue({ status: 'MISSING' });
});
afterEach(() => vi.unstubAllGlobals());

describe('CoachAccessSection', () => {
    it('lists the coach, what they can do and recent changes', async () => {
        const text = (await mount()).text();
        expect(text).toContain('Coach Example');
        expect(text).toContain('They can see your plan');
        expect(text).toContain('Added a goal (Goals, 5 Jan)');
    });

    it('removes access only after confirming', async () => {
        const screen = await mount();
        await screen.click('Remove access for Coach Example');
        expect(mocks.revoke).not.toHaveBeenCalled();
        await screen.click('Remove access');
        expect(mocks.revoke).toHaveBeenCalledWith('athlete-1', 'coach-1');
    });

    it('is compact without a coach and saves the shift settings without attribution', async () => {
        mocks.grants.mockResolvedValue(available([]));
        mocks.changes.mockResolvedValue(available([]));
        const screen = await mount();
        expect(screen.text()).toContain('You have no coach.');
        expect(screen.text()).not.toContain('Recent changes');
        await screen.change(screen.field(/Move missed sessions/), true);
        await screen.submit();
        expect(mocks.saveCoaching).toHaveBeenCalledWith('athlete-1', expect.objectContaining({ autoShiftEnabled: true }));
        expect(mocks.saveCoaching.mock.calls[0]).toHaveLength(2);
    });

    it.each([
        { status: 'UNAVAILABLE', operation: 'read', retryable: true },
        { status: 'AVAILABLE', data: [], revision: null, issues: [{ code: 'schema-validation-failed', documentPath: 'coach_grants' }] },
    ])('never reports no coach when the list cannot be read', async state => {
        mocks.grants.mockResolvedValue(state);
        const screen = await mount();
        expect(screen.text()).not.toContain('You have no coach.');
        expect(screen.button('Retry who has access')).toBeDefined();
    });
});
