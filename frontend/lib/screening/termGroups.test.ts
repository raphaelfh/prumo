import {expect, it} from 'vitest';

import {PROTOCOL, term} from '@/test/helpers/keyTerms';
import type {KeyTermRead} from '@/services/keyTermsService';

import {termGroups} from './termGroups';

it('puts the terms of a criterion and of an element that left the protocol in the last group', () => {
  const mine = (word: string, of: Partial<KeyTermRead> = {}) => term(word, {id: word, origin: 'person', mine: true, ...of});
  const terms = [
    mine('ward', {criterion_id: 'old', criterion_text: 'On a ward'}),
    mine('mortality', {element: 'outcomes', criterion_text: 'Outcome(s)'}),
    mine('usual care', {element: 'comparator_models', criterion_text: 'Comparator'}),
    mine('at night'),
  ];
  expect(termGroups(terms, {...PROTOCOL, terms}, []).map(({key, terms: listed}) => [key, listed.map(({text}) => text)])).toEqual([
    ['others', ['mortality', 'at night']],
    ['gone', ['ward', 'usual care']],
  ]);
});
