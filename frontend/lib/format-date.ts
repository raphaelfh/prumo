// UTC, so a calendar date someone typed never shifts a day with the viewer's time zone.
const CALENDAR_DATE = new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeZone: 'UTC'});

/** `2026-03-12` -> `Mar 12, 2026`: a date with no time of day, shown as the same day everywhere. */
export function formatCalendarDate(date: string): string {
  return CALENDAR_DATE.format(new Date(date));
}

const TIMESTAMP = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** `2026-12-01T10:00:00Z` -> `Dec 1, 2026, 10:00 AM UTC`: a moment, shown in UTC so a log reads the same for everyone. */
export function formatTimestamp(iso: string): string {
  return TIMESTAMP.format(new Date(iso));
}
