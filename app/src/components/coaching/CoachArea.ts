/** One independently loading and saving area of a coaching screen. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataState } from '../../engine/dataState';
import { AthleteProfileMissingError } from '../../coaching/errors';

export type CoachAccessErrorHandler = (error: unknown) => void;

/** An error whose message is written for the screen. */
export class CoachAreaError extends Error {
    readonly code: string | undefined;

    constructor(message: string, code?: string) {
        super(message);
        this.name = 'CoachAreaError';
        this.code = code;
    }
}

/** Unwraps a read. `onMissing` decides what an absent document means for this area. */
export function requireCoachData<T>(state: DataState<T>, onMissing?: () => T): T {
    if (state.status === 'AVAILABLE') return state.data;
    if (state.status === 'MISSING') {
        if (onMissing) return onMissing();
        throw new AthleteProfileMissingError();
    }
    if (state.status === 'UNAVAILABLE') {
        throw new CoachAreaError('Could not load. Try again.', state.retryable ? 'unavailable' : 'permission-denied');
    }
    throw new CoachAreaError('Saved data could not be read. Nothing was changed.');
}

const shownMessage = (error: unknown, fallback: string): string =>
    error instanceof CoachAreaError || error instanceof AthleteProfileMissingError ? error.message : fallback;

type Loaded<T> = { load: () => Promise<T>; attempt: number } & ({ status: 'ready'; data: T } | { status: 'error'; message: string });

export type CoachAreaState<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

/** `load` must be stable (`useCallback`): a new function loads again. */
export function useCoachArea<T>(load: () => Promise<T>, onError?: CoachAccessErrorHandler) {
    const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
    const [attempt, setAttempt] = useState(0);
    const report = useRef(onError);
    useEffect(() => { report.current = onError; }, [onError]);

    useEffect(() => {
        let cancelled = false;
        load().then(data => {
            if (!cancelled) setLoaded({ load, attempt, status: 'ready', data });
        }).catch((error: unknown) => {
            if (cancelled) return;
            setLoaded({ load, attempt, status: 'error', message: shownMessage(error, 'Could not load. Try again.') });
            if (!(error instanceof AthleteProfileMissingError)) report.current?.(error);
        });
        return () => { cancelled = true; };
    }, [load, attempt]);

    const state: CoachAreaState<T> = loaded && loaded.load === load && loaded.attempt === attempt ? loaded : { status: 'loading' };
    const retry = useCallback(() => setAttempt(current => current + 1), []);
    const setData = useCallback((data: T) => setLoaded(current => current?.status === 'ready' ? { ...current, data } : current), []);
    return { state, retry, setData };
}

export function useCoachSave(onError?: CoachAccessErrorHandler) {
    const [status, setStatus] = useState<{ saving: boolean; saved: boolean; error: string | null }>({ saving: false, saved: false, error: null });
    const run = useCallback(async (operation: () => Promise<void>): Promise<boolean> => {
        setStatus({ saving: true, saved: false, error: null });
        try {
            await operation();
            setStatus({ saving: false, saved: true, error: null });
            return true;
        } catch (error: unknown) {
            setStatus({ saving: false, saved: false, error: shownMessage(error, 'Could not save. Reload and try again.') });
            if (!(error instanceof AthleteProfileMissingError)) onError?.(error);
            return false;
        }
    }, [onError]);
    return { ...status, run };
}
