import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ grants: vi.fn(), preferences: vi.fn(), run: vi.fn() }));
vi.mock('./grantService', () => ({ listActiveGrants: mocks.grants }));
vi.mock('../services/preferencesService', () => ({ preferencesService: { getPreferences: mocks.preferences } }));
vi.mock('../planShift/planShiftService', () => ({ planShiftService: { run: mocks.run } }));
import { SHIFT_TIMEOUT_MS, createDailyShift, readHasCoach } from './athleteDay';

const DAY = '2027-01-05';
const shifted = { kind: 'shifted' } as const;

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { onLine: true });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.preferences.mockReset().mockResolvedValue({});
    mocks.run.mockReset().mockResolvedValue(shifted);
    mocks.grants.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('readHasCoach', () => {
    it('is unknown, never "no", when grants cannot be read or take too long', async () => {
        mocks.grants.mockResolvedValueOnce({ status: 'UNAVAILABLE', operation: 'x', retryable: true });
        expect(await readHasCoach('u1')).toBeNull();
        mocks.grants.mockReturnValueOnce(new Promise(() => undefined));
        const slow = readHasCoach('u1');
        await vi.advanceTimersByTimeAsync(SHIFT_TIMEOUT_MS);
        expect(await slow).toBeNull();
        mocks.grants.mockResolvedValueOnce({ status: 'AVAILABLE', data: [{}], revision: null });
        expect(await readHasCoach('u1')).toBe(true);
        mocks.grants.mockResolvedValueOnce({ status: 'AVAILABLE', data: [], revision: null });
        expect(await readHasCoach('u1')).toBe(false);
    });
});

describe('createDailyShift', () => {
    it('runs once per account and day, and again after a reset', async () => {
        const shift = vi.fn().mockResolvedValue(shifted);
        const daily = createDailyShift(shift);
        expect(await daily.run('u1', DAY, vi.fn())).toEqual(shifted);
        expect(await daily.run('u1', DAY, vi.fn())).toEqual(shifted);
        expect(shift).toHaveBeenCalledTimes(1);
        await daily.run('u1', '2027-01-06', vi.fn());
        daily.reset();
        await daily.run('u1', '2027-01-06', vi.fn());
        expect(shift).toHaveBeenCalledTimes(3);
    });

    it('tries again after a failure or an incomplete check', async () => {
        const shift = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ kind: 'not_checked' }).mockResolvedValue(shifted);
        const daily = createDailyShift(shift);
        expect(await daily.run('u1', DAY, vi.fn())).toEqual({ kind: 'not_checked' });
        expect(await daily.run('u1', DAY, vi.fn())).toEqual({ kind: 'not_checked' });
        expect(await daily.run('u1', DAY, vi.fn())).toEqual(shifted);
    });

    it('opens after five seconds and reports the late result once', async () => {
        let finish: (value: typeof shifted) => void = () => undefined;
        const daily = createDailyShift(() => new Promise(resolve => { finish = resolve; }));
        const onLate = vi.fn();
        const opened = daily.run('u1', DAY, onLate);
        await vi.advanceTimersByTimeAsync(SHIFT_TIMEOUT_MS);
        expect(await opened).toEqual({ kind: 'not_checked' });
        finish(shifted);
        await vi.advanceTimersByTimeAsync(0);
        expect(onLate).toHaveBeenCalledExactlyOnceWith(shifted);
    });

    it('a result in time is not reported as late', async () => {
        const onLate = vi.fn();
        await createDailyShift(async () => shifted).run('u1', DAY, onLate);
        await vi.advanceTimersByTimeAsync(SHIFT_TIMEOUT_MS * 2);
        expect(onLate).not.toHaveBeenCalled();
    });

    it('waits for a running session, then says once that a check is due', async () => {
        const shift = vi.fn().mockResolvedValue(shifted);
        const daily = createDailyShift(shift);
        expect(daily.setSessionRunning(true)).toBe(false);
        expect(await daily.run('u1', DAY, vi.fn())).toBeNull();
        expect(shift).not.toHaveBeenCalled();
        expect(daily.setSessionRunning(false)).toBe(true);
        expect(daily.setSessionRunning(false)).toBe(false);
        expect(await daily.run('u1', DAY, vi.fn())).toEqual(shifted);
        // Nothing was skipped during this one.
        daily.setSessionRunning(true);
        expect(daily.setSessionRunning(false)).toBe(false);
    });

    it('does nothing offline or while the engine plans', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        expect(await createDailyShift().run('u1', DAY, vi.fn())).toEqual({ kind: 'not_checked' });
        vi.stubGlobal('navigator', { onLine: true });
        mocks.preferences.mockResolvedValue({ engineRecommendationsEnabled: true });
        expect(await createDailyShift().run('u1', DAY, vi.fn())).toEqual({ kind: 'none' });
        expect(mocks.run).not.toHaveBeenCalled();
    });
});
