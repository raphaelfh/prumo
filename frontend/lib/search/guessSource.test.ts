import {describe, expect, it} from 'vitest';

import {parseRisFile} from '@/lib/risParser';
import {bvsDatabaseCounts, guessSource} from '@/lib/search/guessSource';

const guess = (...tagsOfEach: string[][]) =>
  guessSource(parseRisFile(tagsOfEach.map((tags) => ['TY  - JOUR', 'TI  - A study', ...tags, 'ER  - '].join('\n')).join('\n')).records);

const EMBASE = ['U2  - L1', 'UR  - https://www.embase.com/search/results?id=L1'];
const SCOPUS = ['UR  - https://www.scopus.com/inward/record.uri?eid=2-s2.0-1'];

describe('guessSource', () => {
  it.each([
    ['embase', EMBASE],
    ['scopus', SCOPUS],
    ['wos', ['AN  - WOS:000123']],
    ['lilacs', ['DP  - https://pesquisa.bvsalud.org', 'ID  - lil-1']],
    ['lilacs', ['DP  - https://pesquisa.bvsalud.org', 'DB  - LILACS', 'ID  - lil-1']],
    ['clinicaltrials', ['AN  - NCT00000001', 'SF  - ClinicalTrials.gov']],
  ])('recognises %s by its signature', (source, tags) => {
    expect(guess(tags, tags)).toBe(source);
  });

  it.each([
    ['a file of two sites', [EMBASE, SCOPUS]],
    ['a file with a record of no known site', [EMBASE, ['DO  - 10.1/x']]],
    ['EBSCO', [['AN  - 123', 'DB  - CINAHL', 'DP  - EBSCOhost']]],
    ['Ovid', [['AN  - 123', 'DB  - Ovid MEDLINE(R)', 'L2  - https://ovidsp.ovid.com/x?AN=123']]],
    ['a record of another database in the BVS portal', [['DP  - https://pesquisa.bvsalud.org', 'DB  - MEDLINE', 'ID  - mdl-1']]],
    ['an address that only names the site', [['UR  - https://x.org/?from=embase.com']]],
    ['an empty list', []],
  ])('does not guess for %s', (_, records) => {
    expect(guess(...records)).toBeNull();
  });
});

describe('bvsDatabaseCounts', () => {
  const BVS = 'DP  - https://pesquisa.bvsalud.org';
  const counts = (...tagsOfEach: string[][]) =>
    bvsDatabaseCounts(parseRisFile(tagsOfEach.map((tags) => ['TY  - JOUR', ...tags, 'ER  - '].join('\n')).join('\n')).records);

  it('item 1: counts the databases the BVS records name, largest first, leaving out a record with no DB', () => {
    const of = (db: string) => [BVS, `DB  - ${db}`];
    expect(counts(of('MEDLINE'), of('LILACS'), of('BINACIS'), of('LILACS'), ['DP  - EBSCOhost', 'DB  - CINAHL'], [BVS])).toEqual([
      {name: 'LILACS', count: 2},
      {name: 'BINACIS', count: 1},
      {name: 'MEDLINE', count: 1},
    ]);
  });

  it('item 1: is empty for one database and for files of other sites', () => {
    expect(counts([BVS, 'DB  - LILACS'], [BVS, 'DB  - LILACS'])).toEqual([]);
    expect(counts(['DP  - EBSCOhost', 'DB  - CINAHL'], ['DP  - EBSCOhost', 'DB  - MEDLINE'])).toEqual([]);
    expect(counts()).toEqual([]);
  });
});
