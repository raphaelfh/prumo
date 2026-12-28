import {describe, expect, it} from 'vitest';

import {PROTOCOL, term} from '@/test/helpers/keyTerms';
import type {KeyTermRead} from '@/services/keyTermsService';

import {criterionRows, protocolsDiffer, termsInRecord} from './termMarks';
import {listedReasons, reasonGroups} from './reasons';

const count = (texts: string[], terms: KeyTermRead[], more = {}) => termsInRecord(texts, {...PROTOCOL, ...more, terms});
const words = (list: readonly {text: string}[] | undefined) => list?.map(({text}) => text);
const of = (id: string) => ({criterion_id: id, criterion_text: id});

describe('termsInRecord', () => {
  it('counts the places over all texts and lists only what is found', () => {
    const found = count(['Adults at home', 'An adult'], [term('Adults', of('c1')), term('elderly', of('c1')), term('Home care', of('c2'))]);
    expect(found.of('include', 'Adults')).toMatchObject({places: 2, terms: [{text: 'Adults'}]});
    expect(found.of('include', 'Home care')).toMatchObject({places: 0, terms: []});
    expect(found.of('exclude', 'Adults')).toBeNull();
  });

  it('gives one place to both criteria that have the word, also written another way, with the look of the first', () => {
    const terms = [term('horses', of('c3')), term('horse', of('c1'))];
    const found = count(['Horses'], terms);
    expect(found.marks.get('Horses')).toEqual([
      {start: 0, end: 6, look: {element: 'population', dashed: false}, criteria: ['c3', 'c1']},
    ]);
    expect(found.of('include', 'Adults')).toMatchObject({places: 1, terms: [{text: 'horse'}]});
    expect(found.of('exclude', 'Animal study')).toMatchObject({places: 1, terms: [{text: 'horses', look: {dashed: true}}]});
  });

  it('a word inside a longer mark counts for its criterion too: the text does have it', () => {
    const text = 'A programme led by nurses';
    const found = count([text], [term('programme led by nurses', of('c1')), term('nurses', of('c2')), term('led', of('c1'))]);
    expect(found.marks.get(text)).toEqual([
      {start: 2, end: 25, look: {element: 'population', dashed: false}, criteria: ['c1', 'c2']},
    ]);
    expect(found.of('include', 'Home care')).toMatchObject({places: 1, terms: [{text: 'nurses'}]});
    expect(found.of('include', 'Adults')).toMatchObject({places: 1, terms: [{text: 'programme led by nurses'}, {text: 'led'}]});
  });

  it('two criteria that differ only in case share an id: both have its terms', () => {
    const criteria = [...PROTOCOL.criteria, {id: 'c1', side: 'include' as const, text: 'adults', element: null}];
    const found = count(['Adults'], [term('Adults', of('c1'))], {criteria});
    expect(found.of('include', 'adults')).toEqual(found.of('include', 'Adults'));
  });

  it('lists apart what is found and has no criterion of today, unless a criterion has the word', () => {
    const found = count(
      ['usual care, MRI, diet and adults'],
      [
        term('adults', of('c1')),
        term('adults'),
        term('usual care', {element: 'comparator_models', criterion_text: 'Comparator'}),
        term('diet', of('old')),
        term('surgery'),
        term('MRI'),
      ],
    );
    expect(found.others).toEqual([
      {text: 'usual care', look: {element: 'comparator_models', dashed: false}, element: 'Comparator', isGone: false},
      {text: 'diet', look: {element: null, dashed: false}, element: null, isGone: true},
      {text: 'MRI', look: {element: null, dashed: false}, element: null, isGone: false},
    ]);
  });

  it('says that an element left the protocol, as it does of a criterion', () => {
    const mine = (word: string, element: KeyTermRead['element']) =>
      term(word, {id: word, origin: 'person', mine: true, element, criterion_text: `Old ${element}`});
    const found = count(
      ['mortality, adults, usual care'],
      [mine('mortality', 'outcomes'), mine('adults', 'population'), mine('usual care', 'comparator_models')],
    );
    // One is described, one has a criterion, one is in the protocol no more.
    expect(found.others).toMatchObject([
      {text: 'mortality', isGone: false},
      {text: 'adults', isGone: false},
      {text: 'usual care', element: 'Old comparator_models', isGone: true},
    ]);
  });

  it('marks with 400 terms at most', () => {
    const found = count(['w399x w400x'], Array.from({length: 401}, (_, n) => term(`w${n}x`)));
    expect(words(found.others)).toEqual(['w399x']);
  });
});

describe('criterionRows', () => {
  it('numbers the criteria as full text numbers its reasons', () => {
    const criteria = {inclusion: ['Adults', 'Home care'], exclusion: ['Animal study', 'Wrong dose']};
    const reasons = ['Not met: Adults', 'Not met: Home care', 'Animal study', 'Wrong dose', 'Other'];
    const numbers = reasonGroups(criteria, reasons, []).flatMap(({under, rows}) =>
      rows.map(({number, reason}) => (under === 'other' ? null : [number, reason.replace('Not met: ', '')])),
    );
    expect(listedReasons(reasons, [])).toHaveLength(5);
    expect(criterionRows(criteria).map(({number, text}) => [number, text])).toEqual(numbers.filter((one) => one !== null));
  });

  it('differs from the terms when either side has a criterion the other does not', () => {
    const rows = criterionRows({inclusion: ['Adults', 'Home care'], exclusion: ['Animal study']});
    expect(protocolsDiffer(rows, PROTOCOL)).toBeNull();
    expect(protocolsDiffer(rows.slice(1), PROTOCOL)).toBe('include\nAdults');
    expect(protocolsDiffer([...rows, {number: 4, side: 'exclude', text: 'Adults'}], PROTOCOL)).toBe('exclude\nAdults');
  });
});
