import {describe, expect, it} from 'vitest';

import {formatCalendarDate, formatTimestamp} from '@/lib/format-date';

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
