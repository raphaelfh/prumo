import {describe, expect, it} from 'vitest';
import shared from '../../../backend/tests/fixtures/screening_term_cases.json';
import {findTerms, fitsLimits, termKey, wholeWords} from './termMatch';

/** The shared file counts Unicode characters; a string counts UTF-16 units. */
const units = (text: string, characters: number) => [...text].slice(0, characters).join('').length;

describe('findTerms', () => {
  it.each(shared.cases.map((one) => [one.name, one] as const))('%s', (_name, {text, terms, found, ...more}) => {
    const places = findTerms(text, terms);
    expect(places.map(({start, end, term}) => ({start, end, term}))).toEqual(
      found.map(({start, end, term}) => ({start: units(text, start), end: units(text, end), term})),
    );
    // The terms without a mark of their own; one of another place is in `found`.
    const marked = new Set(places.map(({term}) => term));
    expect(places.flatMap(({covers}) => covers).filter((term) => !marked.has(term)).sort()).toEqual([...((more as {covered?: string[]}).covered ?? [])].sort());
  });

  it('points at the letters as they are written', () => {
    const text = '😀 the ﬁnal cafe\u0301 vi\u00adsit';
    const written = findTerms(text, ['final', 'café', 'visit']).map(({start, end}) => text.slice(start, end));
    expect(written).toEqual(['ﬁnal', 'cafe\u0301', 'vi\u00adsit']);
  });

  it('names every term that fits a place, the one that marks it first', () => {
    const found = findTerms('Adults in home care', ['adult', 'home care', 'Adults', 'care', 'home-care']);
    expect(found.map(({term, fits}) => [term, fits])).toEqual([
      ['adult', ['adult', 'Adults']],
      ['home care', ['home care', 'home-care']],
    ]);
  });

  it('gives with 400 terms what each gives alone', () => {
    const word = (n: number) => `w${n}x`;
    const terms = Array.from({length: 400}, (_, n) => word(n));
    const text = Array.from({length: 900}, (_, n) => word((n * 7) % 650)).join(' ');
    const alone = terms.flatMap((term) => findTerms(text, [term])).sort((a, b) => a.start - b.start);
    expect(alone.length).toBeGreaterThan(300);
    expect(findTerms(text, terms)).toEqual(alone);
  });
});

describe('wholeWords', () => {
  it.each([
    ['5 mg', '2.5 mg'],
    ['BMI 30', 'BMI 30.5'],
    ['000 beds', '1,000 beds'],
    ['5 mg, 10', '5 mg, 10'],
  ])('takes the whole number: %s', (selected, whole) => {
    const start = whole.indexOf(selected);
    expect(wholeWords(whole, start, start + selected.length)).toBe(whole);
  });

  it('takes a selection of any number of words', () => {
    const text = 'ab '.repeat(200_000);
    expect(wholeWords(text, 1, text.length - 2)).toBe(text.trim());
  });
});

describe('termKey and fitsLimits', () => {
  it.each(shared.terms.map((one) => [one.term, one] as const))('%s', (term, {key, fits}) => {
    expect(termKey(term)).toBe(key);
    expect(fitsLimits(term)).toBe(fits);
  });
});
