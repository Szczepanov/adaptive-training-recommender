import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { athleteMaxesEdit, athleteWeightEdit } from './AthletePreferenceData';
import { AthleteSetup } from './AthleteSetup';
import { coachMount } from './CoachRender.testSupport';
import { createDefaultTrainingSettings } from '../../services/trainingSettingsService';

vi.mock('react', async original => (await import('./CoachRender.testSupport')).coachReactMock(await original()));
vi.mock('../useOverlayDialog', () => ({ useOverlayDialog: () => {} }));
const mocks = vi.hoisted(() => ({
    getPreferencesState: vi.fn(), updateAsCoach: vi.fn(), peek: vi.fn(), updateSettings: vi.fn(), getSettings: vi.fn(),
    getCoaching: vi.fn(), saveCoaching: vi.fn(),
}));
vi.mock('../Goals', () => ({ Goals: () => <p>goals section</p> }));
vi.mock('../../services/preferencesService', () => ({
    preferencesService: { getPreferencesState: mocks.getPreferencesState, updateAsCoach: mocks.updateAsCoach },
}));
vi.mock('../../services/trainingSettingsService', async original => ({
    ...await original<typeof import('../../services/trainingSettingsService')>(),
    trainingSettingsService: { peekTrainingSettingsState: mocks.peek, updateTrainingSettings: mocks.updateSettings, getTrainingSettings: mocks.getSettings },
}));
vi.mock('../../coaching/coachingSettingsService', async original => ({
    ...await original<typeof import('../../coaching/coachingSettingsService')>(),
    coachingSettingsService: { getState: mocks.getCoaching, save: mocks.saveCoaching },
}));

const preferences = { userId: 'a1', defaultWeekdayTimeMin: 45, defaultWeekendTimeMin: 60, performanceProfile: {}, updatedAt: 'x' };
const available = <T,>(data: T) => ({ status: 'AVAILABLE', data, revision: null });
const onAccessError = vi.fn();
const mount = () => coachMount(<AthleteSetup athleteId="a1" coachUid="coach-1" onAccessError={onAccessError} />);

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    mocks.getPreferencesState.mockResolvedValue(available(preferences));
    mocks.updateAsCoach.mockResolvedValue(preferences);
    mocks.peek.mockResolvedValue(available(createDefaultTrainingSettings('a1')));
    mocks.updateSettings.mockResolvedValue(createDefaultTrainingSettings('a1'));
    mocks.getCoaching.mockResolvedValue({ status: 'MISSING' });
});
afterEach(() => vi.unstubAllGlobals());

describe('AthleteSetup', () => {
    it('saves one area with its own coach attribution', async () => {
        const screen = await mount();
        await screen.change(screen.field('Weekday session'), '30');
        await screen.submit(2);
        expect(mocks.updateAsCoach).toHaveBeenCalledWith('a1',
            { defaultWeekdayTimeMin: 30, defaultWeekendTimeMin: 60 },
            expect.objectContaining({ coachUid: 'coach-1', area: 'setup' }));
        expect(mocks.getSettings).not.toHaveBeenCalled();
    });

    it('asks for the app to be opened when profiles are missing, but offers schedule defaults', async () => {
        mocks.getPreferencesState.mockResolvedValue({ status: 'MISSING' });
        mocks.peek.mockResolvedValue({ status: 'MISSING' });
        const screen = await mount();
        expect(screen.text()).toContain('Ask them to open the app once.');
        expect(screen.field('Monday')?.props.checked).toBe(true);
        expect(onAccessError).not.toHaveBeenCalled();
    });

    it('offers no schedule save when the settings cannot be read, and reports denial', async () => {
        mocks.getCoaching.mockResolvedValue({ status: 'UNAVAILABLE', operation: 'read', retryable: false });
        const screen = await mount();
        expect(screen.button('Save schedule')).toBeUndefined();
        expect(screen.button('Retry automatic shift')).toBeDefined();
        expect(onAccessError).toHaveBeenCalledWith(expect.objectContaining({ code: 'permission-denied' }));
        expect(screen.button('Save equipment')).toBeDefined();
    });

    it('saves equipment and schedule separately', async () => {
        const screen = await mount();
        await screen.change(screen.field('Treadmill'), true);
        await screen.submit(4);
        expect(mocks.updateSettings).toHaveBeenCalledWith('a1', { equipment: { treadmill: true } },
            expect.objectContaining({ area: 'setup' }));
        expect(mocks.saveCoaching).not.toHaveBeenCalled();
        await screen.change(screen.field(/Move missed sessions/), true);
        await screen.submit(3);
        expect(mocks.saveCoaching).toHaveBeenCalledWith('a1', expect.objectContaining({ autoShiftEnabled: true }),
            expect.objectContaining({ area: 'schedule' }));
    });

    it('disables saving while offline', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        const screen = await mount();
        await screen.change(screen.field('Weekday session'), '30');
        expect(screen.button('Save session length')?.props.disabled).toBe(true);
        await screen.submit(2);
        expect(mocks.updateAsCoach).not.toHaveBeenCalled();
    });

    it('applies typed maxes as coach values and clears blank ones', () => {
        const edit = athleteMaxesEdit({ back_squat: '120', bench_press: '' }, '2027-01-06T10:00:00Z');
        expect(edit.clearedEstimated1RmIds).toEqual(['bench_press']);
        expect(edit.performanceProfile!({}).estimated1RmSources?.back_squat?.source).toBe('coach');
    });

    it('marks a typed body weight as set by the coach', () => {
        const profile = athleteWeightEdit('80', '2027-01-06T10:00:00Z').performanceProfile!({ bodyFatPct: 15 });
        expect(profile).toMatchObject({ weightKg: 80, bodyFatPct: 15, targetSources: { weightKg: 'coach' } });
    });
});
