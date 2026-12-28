import {describe, expect, it} from 'vitest';

import {startingTexts} from '@/lib/protocol/startingTexts';
import {sourceOfName} from './sourceNames';

const TYPES = ['', 'interventional', 'predictive_model', 'diagnostic', 'prognostic', 'qualitative', 'scoping', 'other'];
const other = (label: string) => ({source: 'other', label});
const known = (source: string) => ({source, label: null});

const SUGGESTED = new Map<string, object>([
  ['MEDLINE (via PubMed)', known('pubmed')],
  ['Embase', known('embase')],
  ['Scopus', known('scopus')],
  ['Web of Science Core Collection', known('wos')],
  ['Cochrane Central Register of Controlled Trials (CENTRAL)', known('central')],
  ['IEEE Xplore', other('IEEE Xplore')],
  ['CINAHL', other('CINAHL')],
  ['APA PsycInfo', other('APA PsycInfo')],
]);

describe('sourceOfName', () => {
  it('every name the protocol suggests', () => {
    const names = new Set(
      TYPES.flatMap((type) =>
        startingTexts('protocol_metadata.databases', type).options.flatMap((option) => option.items ?? []),
      ),
    );
    // A name missing in the table, or one no longer suggested, fails here.
    expect([...names].sort()).toEqual([...SUGGESTED.keys()].sort());
    for (const name of names) expect(sourceOfName(name), name).toEqual(SUGGESTED.get(name));
  });

  it.each([
    ['pub med', 'pubmed'],
    ['MEDLINE/PubMed', 'pubmed'],
    ['PubMed (MEDLINE)', 'pubmed'],
    ['Medline', 'pubmed'],
    ['EMBASE.com', 'embase'],
    ['Cochrane library', 'central'],
    ['Cochrane CENTRAL', 'central'],
    ['cochrane', 'central'],
    ['Web of Science', 'wos'],
    ['WoS', 'wos'],
    [' LILACS ', 'lilacs'],
    ['ClinicalTrials.gov', 'clinicaltrials'],
    ['Clinical Trials', 'clinicaltrials'],
    ['ICTRP', 'ictrp'],
    ['WHO ICTRP', 'ictrp'],
  ])('case, punctuation and spaces are ignored: %s', (name, source) => {
    expect(sourceOfName(name)).toEqual(known(source));
  });

  it.each(['MEDLINE (Ovid)', 'Ovid MEDLINE', 'PubMed via EBSCO', 'MEDLINE ProQuest', 'Embase (Ovid)'])(
    "a vendor's name is never PubMed: %s",
    (name) => expect(sourceOfName(name)).toEqual(other(name)),
  );

  it.each(['PubMed Central', 'Embase Classic', 'Medline Plus', 'CENTRAL Asia Index', '', 'constructor'])(
    'it never guesses: "%s"',
    (name) => expect(sourceOfName(name)).toEqual(other(name)),
  );

  it('the label is the trimmed name', () => {
    expect(sourceOfName('  IEEE Xplore ')).toEqual(other('IEEE Xplore'));
  });
});
