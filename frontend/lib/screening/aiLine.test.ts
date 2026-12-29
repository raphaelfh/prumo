import {beforeEach, describe, expect, it, vi} from 'vitest';

import {lastSuggestedLine, rememberSuggestedLine} from '@/lib/screening/aiLine';

beforeEach(() => localStorage.clear());

describe('the last suggested line of this browser', () => {
  it('is nothing on a first visit', () => {
    expect(lastSuggestedLine('u1', 'p1')).toBeNull();
  });

  it('is kept per person and project', () => {
    rememberSuggestedLine('u1', 'p1', 45);
    expect(lastSuggestedLine('u1', 'p1')).toBe(45);
    expect(lastSuggestedLine('u2', 'p1')).toBeNull();
    expect(lastSuggestedLine('u1', 'p2')).toBeNull();
    expect(localStorage.getItem('prumo:ai-line:u1:p1')).toBe('45');
  });

  it('keeps 0, and forgets where none is suggested', () => {
    rememberSuggestedLine('u1', 'p1', 0);
    expect(lastSuggestedLine('u1', 'p1')).toBe(0);
    rememberSuggestedLine('u1', 'p1', null);
    expect(lastSuggestedLine('u1', 'p1')).toBeNull();
  });

  it('takes nothing that is no line', () => {
    for (const bad of ['', 'x', '101', '-1', '4.5']) {
      localStorage.setItem('prumo:ai-line:u1:p1', bad);
      expect(lastSuggestedLine('u1', 'p1')).toBeNull();
    }
  });

  it('works without storage', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(lastSuggestedLine('u1', 'p1')).toBeNull();
    get.mockRestore();
  });
});
