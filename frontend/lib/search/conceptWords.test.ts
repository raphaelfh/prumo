import {describe, expect, it} from 'vitest';

import {wordFinder} from '@/lib/search/conceptWords';
import type {Concept, Term} from '@/lib/search/strategyDocument';

const word = (text: string): Term => ({kind: 'word', text});
const nearby = (text: string): Term => ({kind: 'nearby', text});
const mesh = (heading: string): Term => ({kind: 'mesh', heading, descriptor: 'D1', narrower: true});
const concept = (id: string, ...terms: Term[]): Concept => ({id, name: id, element: null, terms});

/** The marked pieces as `[text, concept]`; the pieces always join to the text. */
function marked(concepts: Concept[], text: string): [string, string][] {
  const pieces = wordFinder(concepts)(text);
  expect(pieces.map((piece) => piece.text).join('')).toBe(text);
  return pieces.flatMap((piece) => (piece.conceptId === null ? [] : [[piece.text, piece.conceptId] as [string, string]]));
}
/** What one term marks. */
const marks = (term: Term | string, text: string) =>
  marked([concept('1', typeof term === 'string' ? word(term) : term)], text).map(([piece]) => piece);

describe('the words of a concept in a text', () => {
  it('a word, a phrase, nearby words in both orders', () => {
    expect(marks('failure', 'Heart failure in adults')).toEqual(['failure']);
    expect(marks('heart failure', 'Heart failure in adults')).toEqual(['Heart failure']);
    expect(marks('heart failure', 'The failure heart')).toEqual([]);
    expect(marks(nearby('heart failure'), 'The failure heart')).toEqual(['failure heart']);
    expect(marks(nearby('heart failure'), 'A heart failure')).toEqual(['heart failure']);
    expect(marks(nearby('heart failure'), 'heart heart')).toEqual([]);
    expect(marks(nearby('heart failure'), 'failure of the heart')).toEqual([]);
  });

  it('case, accents and hyphens', () => {
    for (const form of ['NFC', 'NFD']) {
      const name = 'Sjögren'.normalize(form);
      expect(marks('sjogren', `In ${name} syndrome`)).toEqual([name]);
      expect(marks(name, 'SJOGREN')).toEqual(['SJOGREN']);
    }
    expect(marks('heart-failure', 'A heart failure')).toEqual(['heart failure']);
    expect(marks('heart failure', 'A Heart-Failure')).toEqual(['Heart-Failure']);
  });

  it('only some signs may stand between two words', () => {
    for (const between of ['  ', '\n', '\u00a0', '-', '\u2010', '–', '/', ', ', "' ", '’ ', ' "', ' “']) {
      expect(marks('heart failure', `heart${between}failure`)).toEqual([`heart${between}failure`]);
    }
    for (const between of [': ', '; ', ' (', ' & ', '</i> ']) {
      expect(marks('heart failure', `heart${between}failure`)).toEqual([]);
    }
  });

  it('a part of a word is not marked', () => {
    expect(marks('art', 'heart')).toEqual([]);
  });

  it('a sentence end parts a phrase', () => {
    expect(marks('heart failure', 'A big heart. Failure followed')).toEqual([]);
    expect(marks(nearby('heart failure'), 'A big heart. Failure followed')).toEqual([]);
  });

  it('a term with its own full stop marks the same text', () => {
    for (const term of ['E. coli', 'S. aureus', "St. John's wort"]) {
      expect(marks(term, `On ${term} today`)).toEqual([term]);
    }
    expect(marks('E. coli', 'E: coli')).toEqual([]);
    expect(marks('E. coli infection', 'An E. coli infection')).toEqual(['E. coli infection']);
    expect(marks('E. coli infection', 'An E. coli. Infection')).toEqual([]);
    expect(marks('E coli', 'E. coli')).toEqual([]);
    expect(marks(nearby('E. coli infection'), 'Infection E. coli')).toEqual(['Infection E. coli']);
    expect(marks(nearby('E. coli infection'), 'Infection. E. coli')).toEqual([]);
    // The one after the last word is the term's own too: that word may come before another.
    expect(marks(nearby('heart U.S.'), 'The U.S. heart')).toEqual(['U.S. heart']);
  });

  it('a term with another sign inside it marks the same text', () => {
    for (const term of ['CD4+ T cells', 'HER2+ breast cancer', 'research & development', 'p(a) test']) {
      expect(marks(term, `On ${term} today`)).toEqual([term]);
    }
    expect(marks('CD4+ T cells', 'CD4+  T-cells')).toEqual(['CD4+  T-cells']);
    // The sign is the term's own, at its place: no other sign, and none that the term lacks.
    expect(marks('CD4+ T cells', 'CD4: T cells')).toEqual([]);
    expect(marks('CD4+ T cells', 'CD4 T+ cells')).toEqual([]);
    expect(marks('CD4 T cells', 'CD4+ T cells')).toEqual([]);
    expect(marks(nearby('HER2+ cancer'), 'Cancer HER2+ and HER2+ cancer')).toEqual(['Cancer HER2', 'HER2+ cancer']);
  });

  it('a part of a decimal number is not marked', () => {
    expect(marks('5 mg', 'given 0.5 mg daily')).toEqual([]);
    expect(marks('5 mg', 'given 0·5 mg daily')).toEqual([]);
    expect(marks('IL-1', 'IL-1.5')).toEqual([]);
    expect(marks(nearby('mg 5'), 'given 0.5 mg daily')).toEqual([]);
    expect(marks('0.5 mg', 'given 0.5 mg daily')).toEqual(['0.5 mg']);
    expect(marks('5 mg', 'Given 5 mg. 5 mg again.')).toEqual(['5 mg', '5 mg']);
    expect(marks('IL-1', 'On IL-1. 5 adults')).toEqual(['IL-1']);
  });

  it('wildcards', () => {
    expect(marks('cardi*', 'Cardiology')).toEqual(['Cardiology']);
    expect(marks('cardi*', 'a cardi')).toEqual(['cardi']);
    expect(marks('heart fail*', 'heart failing')).toEqual(['heart failing']);
    expect(marks('type 2*', 'type 2a')).toEqual(['type 2a']);
    expect(marks('covid-19*', 'COVID-19')).toEqual(['COVID-19']);
    expect(marks('tumo*r', 'tumour tumor tumours')).toEqual(['tumour', 'tumor']);
    // The parts of the term do not share a letter of the word.
    expect(marks('anna*a', 'anna annaa')).toEqual(['annaa']);
    expect(marks('wom*n', 'woman women')).toEqual([]);
    expect(marks('car*', 'cardiology car')).toEqual([]);
    expect(marks('*', 'any word')).toEqual([]);
  });

  it('a MeSH heading is marked by its own words', () => {
    const heading = mesh('Diabetes Mellitus, Type 2');
    expect(marks(heading, 'Diabetes mellitus, type 2 in adults')).toEqual(['Diabetes mellitus, type 2']);
    expect(marks(heading, 'type 2 diabetes')).toEqual([]);
  });

  it('a word of two concepts takes the first', () => {
    const concepts = [concept('1', word('failure')), concept('2', word('heart failure'))];
    expect(marked(concepts, 'Heart failure')).toEqual([
      ['Heart', '2'],
      ['failure', '1'],
    ]);
  });

  it('two words of one concept are one piece only when one match of it holds both', () => {
    const apart = [concept('1', word('heart'), word('failure')), concept('2', word('heart failure'))];
    expect(marked(apart, 'heart failure')).toEqual([
      ['heart', '1'],
      ['failure', '1'],
    ]);
    const over = [concept('1', word('chronic heart'), word('heart failure'))];
    expect(marked(over, 'chronic heart failure')).toEqual([['chronic heart failure', '1']]);
  });

  it('markup and symbols stay', () => {
    const text = '<i>E. coli</i> & 𝛽-blockers 😀';
    expect(marks('E. coli', text)).toEqual(['E. coli']);
    expect(marks('𝛽-blockers', text)).toEqual(['𝛽-blockers']);
    expect(marks('nothing', text)).toEqual([]);
  });

  it('a hostile term ends', () => {
    const stars = `aaaa${'*a'.repeat(59)}*b`;
    expect(marks(stars, 'a'.repeat(100_000))).toEqual([]);
    // Its two ends fit, so the scan reads the word through, once.
    const scanned = `aaaa${'*a'.repeat(58)}*c*b`;
    const long = 'a'.repeat(99_999);
    expect(marks(scanned, `${long}b`)).toEqual([]);
    expect(marks(scanned, `${long}cb`)).toEqual([`${long}cb`]);
    const terms = Array.from({length: 1000}, (_, n) => word(n % 2 ? `word${n} other` : `same${n}*`));
    const text = Array.from({length: 20_000}, (_, n) => `word${n % 1000}`).join(' ');
    expect(marked([concept('1', ...terms)], text)).toEqual([]);
  });

  it('no concept, no term, empty text', () => {
    const plain = [{text: 'Heart failure', conceptId: null}];
    expect(wordFinder([])('Heart failure')).toEqual(plain);
    expect(wordFinder([concept('1')])('Heart failure')).toEqual(plain);
    expect(wordFinder([concept('1', word('--'))])('Heart failure')).toEqual(plain);
    expect(wordFinder([concept('1', word('heart'))])('')).toEqual([]);
  });
});
