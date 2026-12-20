import {describe, expect, it} from 'vitest';

import {formatCalendarDate} from '@/lib/format-date';

describe('formatCalendarDate', () => {
  it('formats a calendar date as typed, whatever the local time zone', () => {
    expect(formatCalendarDate('2026-03-12')).toBe('Mar 12, 2026');
    expect(formatCalendarDate('2026-01-01')).toBe('Jan 1, 2026');
  });
});
