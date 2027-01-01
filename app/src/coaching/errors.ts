/** A coach cannot create an athlete's profile documents: only the athlete's own app does that. */
export class AthleteProfileMissingError extends Error {
    constructor() {
        super('Ask them to open the app once.');
        this.name = 'AthleteProfileMissingError';
    }
}
