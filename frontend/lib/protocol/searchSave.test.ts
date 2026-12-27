import {describe, expect, it} from 'vitest';

import type {Edits} from '@/lib/protocol/fields';
import {blockingEdit, handTypedLimits, sameSearch, searchEdits, whySaveIsOff, type SaveOff} from '@/lib/protocol/searchSave';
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
  const edits = {review_title: 'Mine', search_strategy: 'mine', [DATABASES]: ['Embase'], [FROM]: '2001-01-01'};

  it('keeps the fields of the searches, without the text', () => {
    expect(searchEdits(edits, 'text')).toEqual({[DATABASES]: ['Embase'], [FROM]: '2001-01-01'});
  });

  it('leaves out the limits a strategy with concepts writes by itself', () => {
    expect(searchEdits(edits, 'blocks')).toEqual({[DATABASES]: ['Embase']});
  });
});

/** Of the strategy with concepts, with these dates. */
const dated = (from_date: string | null, to_date: string | null = null, reason = 'New drug', over: object = {}) => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  return strategyRead({...document, limits: {...document.limits, dates: {from_date, to_date, reason}}, ...over} as StrategyDocument, 4);
};

describe('sameSearch', () => {
  const reused = [{note: 'From theirs', reference: 'Ana 2020', kind: 'review'}];

  it('names, notes and reused sources do not count', () => {
    const theirs = dated('2010-01-01', null, 'New drug', {reused});
    (theirs.document as BlocksStrategy).concepts[0].name = 'Patients';
    expect(sameSearch(concepts, {...theirs, row_version: 9})).toBe(true);
    expect(sameSearch(text, strategyRead(textStrategy('asthma', {reused}), 5))).toBe(true);
  });

  it('the same text with line breaks around it is the same', () => {
    expect(sameSearch(text, strategyRead(textStrategy('\nasthma\r\n'), 5))).toBe(true);
  });

  it.each<[string, typeof concepts, typeof concepts]>([
    ['another reason of a limit', concepts, dated('2010-01-01', null, 'Another reason')],
    ['another end date', concepts, dated('2010-01-01', '2020-01-01')],
    ['no limit', concepts, strategyRead(blocksStrategy(word('asthma')), 4)],
    ['other text', text, strategyRead(textStrategy('wheeze'), 4)],
    ['another limits note of a text', text, strategyRead(textStrategy('asthma', {limits_note: 'Adults'}), 4)],
    ['the same query written as text', concepts, strategyRead(textStrategy(concepts.query_text), 4)],
  ])('%s is another search', (_, a, b) => {
    expect(sameSearch(a, b)).toBe(false);
    expect(sameSearch(b, a)).toBe(false);
  });
});

describe('handTypedLimits', () => {
  const TO = 'protocol_metadata.search_date_to';
  const wrote = (search_date_from: string | null) => ({search_date_from, search_date_to: null, language_restrictions: null});
  const row = {key: FROM, stored: '1999-01-01', next: '2010-01-01'};

  it.each<[string, Parameters<typeof handTypedLimits>, unknown[]]>([
    ['blank stored', [protocolReadWith({[FROM]: ' '}), concepts, null], []],
    ['equal to the new one', [protocolReadWith({[FROM]: '2010-01-01'}), concepts, null], []],
    ['what an earlier save wrote', [protocolReadWith({[FROM]: '1999-01-01'}), concepts, wrote('1999-01-01')], []],
    ['typed and different', [protocolReadWith({[FROM]: '1999-01-01'}), concepts, wrote('2005-01-01')], [row]],
    ['typed, beside a typed text', [protocolReadWith({[FROM]: '1999-01-01'}), concepts, null], [row]],
    ['a limit the strategy does not have', [protocolReadWith({[TO]: '1999-01-01'}), concepts, null], []],
    ['a text strategy', [protocolReadWith({[FROM]: '1999-01-01'}), text, null], []],
    ['protocol_fields missing', [protocolReadWith({[FROM]: '1999-01-01'}), {...concepts, protocol_fields: undefined}, null], []],
    ['protocol_fields null', [protocolReadWith({[FROM]: '1999-01-01'}), {...concepts, protocol_fields: null}, null], []],
  ])('%s', (_, args, rows) => {
    expect(handTypedLimits(...args)).toEqual(rows);
  });
});
