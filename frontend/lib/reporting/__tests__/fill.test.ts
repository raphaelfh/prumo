import {describe, expect, it} from 'vitest';

import {fill} from '@/lib/reporting/fill';

describe('fill', () => {
  it('puts a value in as it is, wherever its name stands', () => {
    expect(fill('{{n}} of {{total}}, {{n}} left', {n: 2, total: 5})).toBe('2 of 5, 2 left');
  });

  it.each(['$&', "a $' b", '$`', '$$'])('a `$` in a value is no pattern: %s', (term) => {
    expect(fill('Options for {{term}}.', {term})).toBe(`Options for ${term}.`);
  });

  it('a value that itself holds a name in braces is not filled', () => {
    expect(fill('{{name}}: a search of {{source}}.', {name: 'My {{source}}', source: 'Embase'})).toBe(
      'My {{source}}: a search of Embase.',
    );
  });

  it('a name with no value stays as it is', () => {
    expect(fill('{{n}} of {{toString}}', {n: 1})).toBe('1 of {{toString}}');
  });
});
