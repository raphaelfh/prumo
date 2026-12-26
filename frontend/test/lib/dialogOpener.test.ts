import {describe, expect, it} from 'vitest';

import {focusedOpener} from '@/lib/dialogOpener';

describe('focusedOpener', () => {
  it('is no one when nothing has the focus: the page body is not an opener', () => {
    expect(document.activeElement).toBe(document.body);
    expect(focusedOpener()).toBeNull();
  });
});
