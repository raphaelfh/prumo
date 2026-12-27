import {describe, expect, it} from 'vitest';

import {fill} from '@/lib/reporting/fill';

describe('fill', () => {
  it('puts a value in as it is, wherever its name stands', () => {
    expect(fill('{{n}} of {{total}}, {{n}} left', {n: 2, total: 5})).toBe('2 of 5, 2 left');
  });

  it.each(['$&', "a $' b", '$`', '$$'])('a `$` in a value is no pattern: %s', (term) => {
    expect(fill('Options for {{term}}.', {term})).toBe(`Options for ${term}.`);
  });
});
