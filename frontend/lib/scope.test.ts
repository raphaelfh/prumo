import {describe, expect, it} from 'vitest';

import {parseScopeParam, withScopeParam} from '@/lib/scope';

describe('parseScopeParam', () => {
  it.each(['included', 'all', 'external'])('accepts %s', (v) => expect(parseScopeParam(v)).toBe(v));
  it.each([null, '', 'INCLUDED', '__proto__', 'all '])('rejects %j', (v) =>
    expect(parseScopeParam(v)).toBeNull());
});

describe('withScopeParam', () => {
  it('appends with ? or &', () => {
    expect(withScopeParam('/projects/p1/extraction/a1', 'all')).toBe('/projects/p1/extraction/a1?scope=all');
    expect(withScopeParam('/projects/p1?tab=extraction', 'included')).toBe('/projects/p1?tab=extraction&scope=included');
  });
});
