import {describe, expect, it} from 'vitest';

import type {Edits} from '@/lib/protocol/fields';
import {blockingEdit, searchEdits, whySaveIsOff, type SaveOff} from '@/lib/protocol/searchSave';
import {protocolQueryRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {blocksStrategy, strategyRead, textStrategy, word} from '@/test/helpers/searchHarness';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';

type Facts = Parameters<typeof whySaveIsOff>[0];

const DATABASES = 'protocol_metadata.databases';
const FROM = 'protocol_metadata.search_date_from';

const since2010 = (() => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  const dates = {from_date: '2010-01-01', to_date: null, reason: 'New drug'};
  return {...document, limits: {...document.limits, dates}} as StrategyDocument;
})();
const concepts = strategyRead(since2010, 4);
const text = strategyRead(textStrategy('asthma'), 4);

const saved = (strategy: typeof concepts) =>
  protocolQueryRead({
    origin: 'saved',
    protocol_text: strategy.query_text,
    query_text: strategy.query_text,
    strategy_version: 4,
    saved_at: '2026-12-20T12:00:00Z',
  });

/** The protocol holds all of the strategy. */
const facts = (over: Partial<Facts> = {}): Facts => ({
  unread: false,
  query: saved(concepts),
  unsaved: false,
  conflict: false,
  strategy: concepts,
  saving: false,
  clash: false,
  drafting: false,
  read: protocolReadWith({search_strategy: concepts.query_text, [FROM]: '2010-01-01'}),
  edits: {},
  ...over,
});
const other = {query: protocolQueryRead()};

describe('whySaveIsOff', () => {
  const rows: [SaveOff, Partial<Facts>][] = [
    ['unread', {unread: true}],
    ['reading', {query: undefined}],
    ['unsaved', {unsaved: true}],
    ['conflict', {conflict: true}],
    ['empty', {strategy: strategyRead(blocksStrategy(), 4)}],
    ['saving', {saving: true}],
    ['clash', {clash: true}],
    ['draft', {drafting: true}],
    ['edits', {edits: {search_strategy: 'mine'}}],
  ];

  it.each(rows)('%s', (reason, over) => {
    expect(whySaveIsOff(facts({...other, ...over}))).toBe(reason);
  });

  it('is on when nothing holds', () => {
    expect(whySaveIsOff(facts(other))).toBeNull();
  });

  it.each(rows.slice(1).map(([reason, over], at) => [rows[at][0], reason, {...over, ...rows[at][1]}] as const))(
    '%s goes before %s',
    (first, _, over) => {
      expect(whySaveIsOff(facts({...other, ...over}))).toBe(first);
    },
  );

  it('edits goes before same', () => {
    expect(whySaveIsOff(facts({edits: {[FROM]: '2010-01-01'}}))).toBe('edits');
  });

  it('same, with all five conditions', () => {
    expect(whySaveIsOff(facts())).toBe('same');
  });

  it('same, with line breaks around the query', () => {
    expect(whySaveIsOff(facts({query: {...saved(concepts), query_text: `\n${concepts.query_text}\r\n`}}))).toBe('same');
  });

  it.each<[string, Partial<Facts>]>([
    ['another query', {query: {...saved(concepts), query_text: 'wheeze'}}],
    ['a databases edit', {edits: {[DATABASES]: ['Embase']}}],
    ['a stale stored date', {read: protocolReadWith({[FROM]: '2009-01-01'})}],
    ['another version of the strategy', {query: {...saved(concepts), strategy_version: 3}}],
    ['the query found through the working strategy only', {query: {...saved(concepts), saved_at: null}}],
  ])('%s is something to save', (_, over) => {
    expect(whySaveIsOff(facts(over))).toBeNull();
  });

  it('a text strategy with other dates stored is same', () => {
    const read = protocolReadWith({[FROM]: '1999-01-01'});
    expect(whySaveIsOff(facts({strategy: text, query: saved(text), read}))).toBe('same');
  });

  it.each([undefined, null])('without protocol_fields (%s) it is never same', (protocol_fields) => {
    expect(whySaveIsOff(facts({strategy: {...concepts, protocol_fields}}))).toBeNull();
    expect(whySaveIsOff(facts({strategy: {...text, protocol_fields}, query: saved(text)}))).toBeNull();
  });

  it('with a text strategy an edit of the dates does not block, with concepts it does', () => {
    const edits: Edits = {[FROM]: '2015-01-01'};
    expect(whySaveIsOff(facts({edits}))).toBe('edits');
    expect(whySaveIsOff(facts({strategy: text, query: saved(text), edits}))).toBeNull();
    expect(blockingEdit(edits, 'blocks')).toBe(FROM);
    expect(blockingEdit(edits, 'text')).toBeNull();
    expect(blockingEdit({search_strategy: 'mine'}, 'text')).toBe('search_strategy');
  });
});

describe('searchEdits', () => {
  it('keeps the fields of the searches, without the text', () => {
    expect(searchEdits({review_title: 'Mine', search_strategy: 'mine', [DATABASES]: ['Embase']})).toEqual({
      [DATABASES]: ['Embase'],
    });
  });
});
