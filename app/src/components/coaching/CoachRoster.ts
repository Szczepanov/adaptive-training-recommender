import type { RosterAthleteRow } from '../../coaching/rosterService';
import { formatCoachDate } from './CoachDates';

/** The lines under an athlete's name in the coach's list. */
export function coachRowLines(row: RosterAthleteRow, today: string): string[] {
    if (row.access === 'ended') return ['Access ended'];
    if (row.error) return [row.error];
    const upcoming = row.today?.length
        ? `Today: ${row.today.join(', ')}`
        : row.next ? `Next: ${row.next.title}, ${formatCoachDate(row.next.date, today)}` : null;
    return [
        row.paused ? 'Plan paused, needs you' : upcoming,
        row.lastTrained ? `Last trained: ${formatCoachDate(row.lastTrained, today)}` : null,
        row.missedCount ? `Missed: ${row.missedCount}` : null,
    ].filter((line): line is string => line !== null);
}
