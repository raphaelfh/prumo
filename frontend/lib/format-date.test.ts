import {describe, expect, it} from 'vitest';

import {formatCalendarDate, formatLocalDate, formatLocalFrom, formatTimestamp} from '@/lib/format-date';

describe('formatCalendarDate', () => {
  it('formats a calendar date as typed, whatever the local time zone', () => {
    expect(formatCalendarDate('2026-03-12')).toBe('Mar 12, 2026');
    expect(formatCalendarDate('2026-01-01')).toBe('Jan 1, 2026');
  });
});

describe('formatTimestamp', () => {
  it('shows a moment in UTC, with the zone, whatever the local time zone', () => {
    expect(formatTimestamp('2026-12-01T10:05:00Z')).toBe('Dec 1, 2026, 10:05 AM UTC');
  });
});

describe('formatLocalDate', () => {
  it('gives the day the moment had for the reader', () => {
    expect(formatLocalDate(new Date(2026, 11, 12, 0, 5).toISOString())).toBe('Dec 12, 2026');
    expect(formatLocalDate(new Date(2026, 11, 12, 23, 55).toISOString())).toBe('Dec 12, 2026');
  });
});

describe('formatLocalFrom', () => {
  it.each([
    [new Date(2026, 11, 23, 14, 5, 0), 'Dec 23, 2:05 PM'],
    [new Date(2026, 11, 23, 14, 4, 1), 'Dec 23, 2:05 PM'],
    [new Date(2026, 11, 23, 23, 59, 30), 'Dec 24, 12:00 AM'],
  ])('shows the first full minute not before it, in local time', (moment, shown) => {
    expect(formatLocalFrom(moment.toISOString())).toBe(shown);
  });
});
