import {describe, expect, it} from 'vitest';

import {groupCriteria, type AiCriterion} from '@/lib/screening/aiBuckets';

const c = (n: number, kind: AiCriterion['kind'], verdict: AiCriterion['verdict']): AiCriterion => ({
  n,
  kind,
  text: `criterion ${n}`,
  verdict,
  quote: null,
  quote_verified: false,
});

describe('groupCriteria', () => {
  it('returns the six buckets in a fixed order, empty ones kept', () => {
    const buckets = groupCriteria([]);
    expect(buckets.map((b) => `${b.kind}:${b.verdict}`)).toEqual([
      'inclusion:met',
      'inclusion:not_met',
      'inclusion:unclear',
      'exclusion:met',
      'exclusion:not_met',
      'exclusion:unclear',
    ]);
    expect(buckets.every((b) => b.criteria.length === 0)).toBe(true);
  });

  it('places each criterion in its kind and verdict bucket, ordered by n', () => {
    const buckets = groupCriteria([
      c(4, 'exclusion', 'met'),
      c(2, 'inclusion', 'met'),
      c(1, 'inclusion', 'met'),
      c(3, 'inclusion', 'unclear'),
    ]);
    const byKey = Object.fromEntries(buckets.map((b) => [`${b.kind}:${b.verdict}`, b.criteria.map((x) => x.n)]));
    expect(byKey['inclusion:met']).toEqual([1, 2]);
    expect(byKey['inclusion:unclear']).toEqual([3]);
    expect(byKey['exclusion:met']).toEqual([4]);
    expect(byKey['exclusion:not_met']).toEqual([]);
  });
});
