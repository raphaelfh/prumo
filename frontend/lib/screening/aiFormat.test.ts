import {describe, expect, it} from 'vitest';

import {formatInterval, pct} from '@/lib/screening/aiFormat';

describe('aiFormat', () => {
  it('formats a proportion as a percentage with one decimal', () => {
    expect(pct(0.8)).toBe('80.0%');
    expect(pct(0.376)).toBe('37.6%');
    expect(pct(0)).toBe('0.0%');
  });

  it('words the interval from its own bounds', () => {
    expect(formatInterval({value: 0.8, low: 0.376, high: 0.964, n: 5})).toBe('95% interval 37.6% to 96.4%');
  });
});
