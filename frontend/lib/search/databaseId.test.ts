import {describe, expect, it} from 'vitest';

import {databaseId} from './databaseId';

describe('databaseId', () => {
  it.each([
    ['MEDLINE (PubMed)', 'pub med'],
    ['EMBASE.com', ' embase '],
    ['Cochrane Library', 'Cochrane Central Register of Controlled Trials (CENTRAL)'],
    [' APA PsycInfo', 'apa psycinfo'],
  ])('"%s" and "%s" are one database', (a, b) => expect(databaseId(a)).toBe(databaseId(b)));

  it.each([
    ['Embase', 'Embase (Ovid)'],
    ['CINAHL', 'CINAHL Plus'],
    ['a.b', 'a b'],
    // Somebody's own name for a base is never one of ours.
    ['Embase', 'other:embase'],
  ])('"%s" and "%s" are two', (a, b) => expect(databaseId(a)).not.toBe(databaseId(b)));
});
