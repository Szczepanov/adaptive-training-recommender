import { addDaysToLocalDateString } from '../utils/localDate.ts';

/** How far ahead of its first day a plan can hold a session the athlete moved earlier. */
export const PRE_START_DAYS = 6;

/**
 * The first day a revision is shown on: the later of its start date and the date it takes effect.
 * A republished plan can start its weeks earlier than the day it takes over.
 */
export const firstDayOf = ({ startDate, supersededFrom }: { startDate: string; supersededFrom?: string | null }): string =>
    supersededFrom && supersededFrom > startDate ? supersededFrom : startDate;

/** True for the six dates before `firstDay`. */
export function isPreStartDate(firstDay: string, date: string): boolean {
    return date < firstDay && date >= addDaysToLocalDateString(firstDay, -PRE_START_DAYS);
}
