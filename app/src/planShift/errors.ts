/** Typed refusals shared by the placement writers and session start (ADR-0055). */

/** The overlay is no longer the version the caller worked from. Reload and retry. */
export class PlacementChangedError extends Error {
    constructor() {
        super('The plan changed. Reload and try again.');
        this.name = 'PlacementChangedError';
    }
}

/** A session in the change was started meanwhile, possibly on another device. It stays put. */
export class SessionStartedError extends Error {
    readonly sessionId: string;

    constructor(sessionId: string) {
        super('A session in this change has already been started.');
        this.name = 'SessionStartedError';
        this.sessionId = sessionId;
    }
}

/** The session being started is no longer planned for this date. */
export class SessionMovedError extends Error {
    constructor() {
        super('Your plan just changed.');
        this.name = 'SessionMovedError';
    }
}

/** What to tell someone whose change to the plan's dates was not saved. */
export function placementFailureMessage(error: unknown): string {
    if (error instanceof SessionStartedError) return 'That session has already been started, so it stays where it is.';
    if (error instanceof PlacementChangedError) return 'Your plan just changed. Check the new dates and try again.';
    return 'That change could not be saved. Check your connection and try again.';
}
