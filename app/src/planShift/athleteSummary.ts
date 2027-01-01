/** One line about an athlete for the coach's list. Read-only: looking never moves anything. */
import { coachingSettingsService, effectiveCoachingSettings } from '../coaching/coachingSettingsService';
import type { RosterAthleteSummary } from '../coaching/rosterService';
import { missedSessions } from './planShift';
import { decideShift, openSessionsOn, readShiftState } from './shiftState';

export async function loadAthleteSummary(athleteId: string, today: string): Promise<RosterAthleteSummary> {
    const [read, settings] = await Promise.all([
        readShiftState(athleteId, today, { askAboutActivities: false }), coachingSettingsService.getState(athleteId)]);
    if (read.kind === 'incomplete') throw new Error('The athlete’s training could not be read completely');
    if (read.kind === 'no_plan') return { today: [], next: null, lastTrained: null, missedCount: 0, paused: false };
    const { state } = read;
    const { autoShiftEnabled, trainingDays } = effectiveCoachingSettings(settings);
    const upcoming = state.active.placed.find(item => item.date > today && (item.status === 'planned' || item.status === 'moved'));
    return {
        today: openSessionsOn(state, today).map(item => item.session.title),
        next: upcoming ? { title: upcoming.session.title, date: upcoming.date } : null,
        lastTrained: state.lastTrained,
        missedCount: missedSessions(state.input).length,
        paused: autoShiftEnabled && decideShift(state, trainingDays).kind === 'paused',
    };
}
