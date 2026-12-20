// UTC, so a calendar date someone typed never shifts a day with the viewer's time zone.
const CALENDAR_DATE = new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeZone: 'UTC'});

/** `2026-03-12` -> `Mar 12, 2026`: a date with no time of day, shown as the same day everywhere. */
export function formatCalendarDate(date: string): string {
  return CALENDAR_DATE.format(new Date(date));
}
