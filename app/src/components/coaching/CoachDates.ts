import { getDayDiff, getLocalDateString } from '../../utils/localDate';

function format(date: string, options: Intl.DateTimeFormatOptions): string {
    const [year, month, day] = date.split('-').map(Number);
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** "Wed" within a week of today, otherwise "8 Jan". */
export function formatCoachDate(date: string, today: string): string {
    return Math.abs(getDayDiff(date, today)) < 7
        ? format(date, { weekday: 'short' })
        : format(date, { day: 'numeric', month: 'short' });
}

/** The Warsaw calendar date of a Firestore timestamp, as "8 Jan". */
export function formatCoachTimestamp(value: { toDate(): Date }): string {
    return format(getLocalDateString(value.toDate()), { day: 'numeric', month: 'short' });
}
