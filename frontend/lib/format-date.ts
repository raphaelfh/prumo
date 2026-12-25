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

const LOCAL_DATE = new Intl.DateTimeFormat('en-US', {dateStyle: 'medium'});

/** `Dec 12, 2026`: the day a moment had in the reader's own time zone. */
export function formatLocalDate(iso: string): string {
  return LOCAL_DATE.format(new Date(iso));
}

const NEXT_MINUTE = new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

/** `Dec 23, 2:05 PM` in the reader's own time zone, never before the moment: 14:04:30 is shown as 2:05 PM. */
export function formatLocalFrom(iso: string): string {
  return NEXT_MINUTE.format(new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000));
}
