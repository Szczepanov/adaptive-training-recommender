const format = (date: string, options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

export const weekdayLabel = (date: string): string => format(date, { weekday: 'short' });

/** "Monday 4 January", for screen readers and announcements. */
export const longDayLabel = (date: string): string =>
    `${format(date, { weekday: 'long' })} ${format(date, { day: 'numeric', month: 'long' })}`;

/** A session id is unique only within its plan, and the week can show two plans. */
export const sessionKey = ({ date, session }: { date: string; session: { id: string } }): string => `${date}|${session.id}`;

/** Ties a card's "View workout" button to the panel it opens below the week. */
export const detailsId = (key: string): string => `external-week-details-${key}`;
