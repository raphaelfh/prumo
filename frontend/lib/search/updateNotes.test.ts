/** What is said of the query on offer before it is run again. */
import {describe, expect, it} from 'vitest';

import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {updateNotes} from '@/lib/search/updateNotes';
import {blocksStrategy, searchRow, textStrategy, word} from '@/test/helpers/searchHarness';

const TODAY = '2026-12-27';
const DIFFERS = 'This query differs from the one of the last run.';
const NOT_SAVED = 'Not in the protocol yet. A manager saves it in Search.';
const SAVE_IT = 'Not in the protocol yet. Save it to the protocol in Search.';
const UNSAVED = 'The strategy in Search has changes that are not saved.';
const ends = (date: string) => `This query stops at ${date}, so it leaves out later records.`;

const offer = (over: Partial<QueryOnOffer> = {}): QueryOnOffer => ({
  from: 'protocol',
  query: 'asthma[tiab]',
  version: 4,
  savedAt: null,
  ...over,
});
const last = (query_text: string | null) => searchRow({source: 'pubmed', query_text});
const until = (to_date?: string | null): StrategyDocument =>
  ({
    ...blocksStrategy(word('asthma')),
    limits: {dates: {from_date: '2000-01-01', to_date, reason: 'x'}, languages: null, types: null, humans: null},
  }) as StrategyDocument;

describe('updateNotes', () => {
  it.each<[string, string | null, string[]]>([
    ['the same query', 'asthma[tiab]', []],
    ['a line break at the end', 'asthma[tiab]\n', []],
    ['another query', 'wheeze[tiab]', [DIFFERS]],
    ['a query that was not kept', null, []],
  ])('against %s', (_name, query, notes) => {
    expect(updateNotes(offer(), textStrategy(), last(query), TODAY, {unsaved: false, canSave: false})).toEqual(notes);
  });

  it.each<[string, StrategyDocument | null, string[]]>([
    ['yesterday', until('2026-12-26'), [ends('Dec 26, 2026')]],
    ['today', until('2026-12-27'), []],
    ['tomorrow', until('2026-12-28'), []],
    ['no end', until(null), []],
    ['an end that is no full date', until('2020'), []],
    ['no date limit', blocksStrategy(word('asthma')), []],
    ['no document', null, []],
  ])('with a date limit that ends: %s', (_name, document, notes) => {
    expect(updateNotes(offer(), document, last('asthma[tiab]'), TODAY, {unsaved: false, canSave: false})).toEqual(notes);
  });

  it('says first that the working strategy is not in the protocol', () => {
    expect(updateNotes(offer({from: 'working'}), until('2026-12-26'), last('wheeze'), TODAY, {unsaved: false, canSave: false})).toEqual([
      NOT_SAVED,
      DIFFERS,
      ends('Dec 26, 2026'),
    ]);
  });

  it('tells who can save it to the protocol to do so', () => {
    const who = {unsaved: false, canSave: true};
    expect(updateNotes(offer({from: 'working'}), null, last('asthma[tiab]'), TODAY, who)).toEqual([SAVE_IT]);
    expect(updateNotes(offer(), null, last('asthma[tiab]'), TODAY, who)).toEqual([]);
  });

  it('names nobody while it is not known who can save it', () => {
    const who = {unsaved: false, canSave: null};
    expect(updateNotes(offer({from: 'working'}), null, last('asthma[tiab]'), TODAY, who)).toEqual(['Not in the protocol yet.']);
  });

  it('says that the strategy in Search has unsaved changes, of the working strategy only', () => {
    expect(updateNotes(offer({from: 'working'}), null, last('wheeze'), TODAY, {unsaved: true, canSave: false})).toEqual([NOT_SAVED, UNSAVED, DIFFERS]);
    expect(updateNotes(offer(), null, last('wheeze'), TODAY, {unsaved: true, canSave: false})).toEqual([DIFFERS]);
  });
});
