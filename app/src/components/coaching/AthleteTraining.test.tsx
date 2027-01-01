import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AthleteTraining } from './AthleteTraining';
import { coachMount } from './CoachRender.testSupport';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({ sessions: vi.fn(), missed: vi.fn(), checkins: vi.fn(), weights: vi.fn(), build: vi.fn(), writeText: vi.fn() }));
vi.mock('./AthleteTrainingData', () => ({
    loadAthleteSessions: mocks.sessions, loadAthleteMissed: mocks.missed, loadAthleteCheckins: mocks.checkins,
    loadAthleteWeights: mocks.weights, buildAthleteWeeklyExport: mocks.build,
}));

const onAccessError = vi.fn();
const mount = () => coachMount(<AthleteTraining athleteId="a1" today="2027-01-06" onAccessError={onAccessError} />);

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { clipboard: { writeText: mocks.writeText } });
    mocks.sessions.mockResolvedValue({ sessions: [{ id: 'e1', date: '2027-01-05', title: 'Full body A', lines: ['Squat', '  5 x 100 kg'] }], incomplete: false });
    mocks.missed.mockResolvedValue([{ id: 's1', date: '2027-01-04', title: 'Full body B' }]);
    mocks.checkins.mockResolvedValue([]);
    mocks.weights.mockResolvedValue({ current: 80, logged: [] });
    mocks.build.mockResolvedValue({ text: 'export text', unreadable: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe('AthleteTraining', () => {
    it('fails one area without hiding the others', async () => {
        mocks.checkins.mockRejectedValue(new Error('boom'));
        const screen = await mount();
        expect(screen.text()).toContain('Full body A');
        expect(screen.text()).toContain('Full body B');
        expect(screen.text()).toContain('Current: 80 kg');
        expect(screen.button('Retry check-ins')).toBeDefined();
        expect(onAccessError).toHaveBeenCalled();
    });

    it('copies the weekly export', async () => {
        const screen = await mount();
        await screen.click('Copy weekly export for AI');
        expect(mocks.build).toHaveBeenCalledWith('a1', '2027-01-06');
        expect(mocks.writeText).toHaveBeenCalledWith('export text');
        expect(onAccessError).not.toHaveBeenCalled();
    });

    it('still gives an export when sources are unreadable, and re-checks access', async () => {
        mocks.build.mockResolvedValue({ text: 'partial', unreadable: ['goals'] });
        mocks.writeText.mockRejectedValue(new Error('blocked'));
        const screen = await mount();
        await screen.click('Copy weekly export for AI');
        expect(screen.all('textarea')[0].props.value).toBe('partial');
        expect(screen.text()).toContain('Could not read: goals.');
        expect(onAccessError).toHaveBeenCalled();
    });
});
