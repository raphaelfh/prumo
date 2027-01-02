/** The queries by database: the tabs, and what typing, keeping and converting do to the map. */
import {describe, expect, it} from 'vitest';

import {convertFromPubmed, fingerprint} from '@/lib/search/convert/convert';

import {
  converted,
  kept,
  labelledQueries,
  noticesOf,
  tabsOf,
  typed,
  type DatabaseQueries,
  type DatabaseQuery,
  type QueryTab,
} from './databaseQueries';

const PUBMED = 'asthma[tiab] AND "Child"[mh]';
const BASE = fingerprint(PUBMED) as string;
const entry = (query: string, state: DatabaseQuery['state'] = 'written', base = ''): DatabaseQuery => ({query, state, base});
const tab = (databases: string[], queries: DatabaseQueries, name: string): QueryTab => {
  const found = tabsOf(databases, queries).find((one) => one.name === name);
  if (!found) throw new Error(`no tab ${name}`);
  return found;
};
const inEmbase = (pubmed: string) => {
  const result = convertFromPubmed(pubmed, 'embase');
  if (!result.ok) throw new Error(result.near);
  return result.query;
};

describe('tabsOf', () => {
  it('one for each database of the list, in its order, without PubMed', () => {
    expect(tabsOf(['Scopus', 'MEDLINE (via PubMed)', 'CINAHL', ' Embase ', '  '], {Embase: entry('a')})).toEqual([
      {id: 'scopus', name: 'Scopus', entryKey: null, listed: true, target: 'scopus'},
      {id: 'other:cinahl', name: 'CINAHL', entryKey: null, listed: true, target: null},
      {id: 'embase', name: 'Embase', entryKey: 'Embase', listed: true, target: 'embase'},
    ]);
  });

  it('a database written two ways has one tab, which finds its query under any spelling', () => {
    expect(tabsOf(['EMBASE.com', 'Embase', 'psycinfo', 'PsycInfo '], {embase: entry('a'), PSYCINFO: entry('b')})).toEqual([
      {id: 'embase', name: 'EMBASE.com', entryKey: 'embase', listed: true, target: 'embase'},
      {id: 'other:psycinfo', name: 'psycinfo', entryKey: 'PSYCINFO', listed: true, target: null},
    ]);
  });

  it('every query left over comes last, by name, and no two tabs share an id', () => {
    const queries = {Scopus: entry('a'), 'MEDLINE (PubMed)': entry('b'), PubMed: entry('c'), 'EMBASE.com': entry('d'), Embase: entry('e')};
    const tabs = tabsOf(['Embase', 'PubMed'], queries);
    expect(tabs.map(({name, entryKey, listed}) => [name, entryKey, listed])).toEqual([
      // The spelling of the list first.
      ['Embase', 'Embase', true],
      ['EMBASE.com', 'EMBASE.com', false],
      ['MEDLINE (PubMed)', 'MEDLINE (PubMed)', false],
      ['PubMed', 'PubMed', false],
      ['Scopus', 'Scopus', false],
    ]);
    const ids = tabs.map(({id}) => id);
    expect(new Set(ids).size).toBe(ids.length);
    // The first tab is the page's own.
    expect(ids).not.toContain('pubmed');
    expect(tabs.find(({name}) => name === 'PubMed')?.target).toBeNull();
  });

  it('does not depend on the order the server stored the map in', () => {
    const queries = {b: entry('1'), B: entry('2'), a: entry('3')};
    expect(tabsOf(['B '], queries)).toEqual(tabsOf(['B '], Object.fromEntries(Object.entries(queries).reverse())));
  });

  it('a tab keeps its id when its database joins the list', () => {
    const queries = {Scopus: entry('a')};
    expect(tabsOf(['Scopus'], queries)[0].id).toBe(tabsOf([], queries)[0].id);
  });

  it('names with a dot or of a built-in are names', () => {
    const queries = {'a.b': entry('1'), ['__proto__']: entry('2')};
    expect(tabsOf(['a.b', '__proto__', 'constructor'], queries).map(({entryKey}) => entryKey)).toEqual(['a.b', '__proto__', null]);
  });

  it('none without another database and without a query', () => expect(tabsOf(['PubMed'], {})).toEqual([]));
});

describe('typed', () => {
  const LIST = ['Embase', 'a.b', '__proto__'];
  const type = (queries: DatabaseQueries, name: string, text: string) => typed(queries, tab(LIST, queries, name), text);

  it('a first text is written by hand', () => {
    expect(type({}, 'Embase', 'a')).toEqual({Embase: entry('a')});
    expect(type({Embase: entry('a')}, 'Embase', 'ab')).toEqual({Embase: entry('ab')});
  });

  it('over a converted one it is edited, and keeps what it was converted from', () => {
    for (const state of ['converted', 'edited'] as const) {
      expect(type({Embase: entry('a', state, 'f1')}, 'Embase', 'ab')).toEqual({Embase: entry('ab', 'edited', 'f1')});
    }
  });

  it('the same text changes nothing', () => {
    const queries = {Embase: entry('a', 'converted', 'f1')};
    expect(type(queries, 'Embase', 'a')).toBe(queries);
  });

  it('a blank text removes the entry, and only it', () => {
    const queries = {Embase: entry('a', 'converted', 'f1'), CINAHL: entry('b')};
    expect(type(queries, 'Embase', '')).toEqual({CINAHL: entry('b')});
    expect(type(queries, 'Embase', ' \n')).toEqual({CINAHL: entry('b')});
    expect(type({}, 'Embase', ' ')).toEqual({});
  });

  it('writes where the query is stored, whatever the list calls it', () => {
    expect(type({embase: entry('a')}, 'Embase', 'b')).toEqual({embase: entry('b')});
  });

  it('keeps the map it was given, and takes any name', () => {
    const queries = {Embase: entry('a')};
    const next = type(type(queries, 'a.b', 'x'), '__proto__', 'y');
    expect(Object.entries(next)).toEqual([['Embase', entry('a')], ['a.b', entry('x')], ['__proto__', entry('y')]]);
    expect(Object.keys(type(next, '__proto__', ''))).toEqual(['Embase', 'a.b']);
    expect(queries).toEqual({Embase: entry('a')});
  });
});

describe('kept', () => {
  const keep = (queries: DatabaseQueries) => kept(queries, tab(['Embase'], queries, 'Embase'), 'f2');

  it('takes the base of today and is edited, so no conversion replaces it unasked', () => {
    for (const state of ['converted', 'edited'] as const) {
      expect(keep({Embase: entry('a', state, 'f1'), CINAHL: entry('b')})).toEqual({Embase: entry('a', 'edited', 'f2'), CINAHL: entry('b')});
    }
  });

  it('has nothing to keep of a text written by hand, or of none', () => {
    expect(keep({Embase: entry('a')})).toEqual({Embase: entry('a')});
    expect(keep({})).toEqual({});
  });
});

describe('converted', () => {
  const LIST = ['Embase', 'Scopus', 'CINAHL', 'LILACS', 'Web of Science'];
  const queries: DatabaseQueries = {
    Embase: entry('old', 'converted', 'f1'),
    LILACS: entry('mine'),
    'Web of Science': entry('changed', 'edited', 'f1'),
  };

  it('of all: fills the empty and the converted, and leaves the rest', () => {
    const result = converted(queries, tabsOf(LIST, queries), PUBMED, 'fill');
    if (!result.ok) throw new Error(result.reason);
    expect(result.filled).toEqual(['Embase', 'Scopus']);
    expect(result.left).toEqual(['CINAHL', 'LILACS', 'Web of Science']);
    expect(result.notesLeft).toBe(false);
    expect(result.queries.Embase).toEqual(entry(inEmbase(PUBMED), 'converted', BASE));
    expect(result.queries.Scopus).toMatchObject({state: 'converted', base: BASE});
    expect(result.queries.LILACS).toBe(queries.LILACS);
    expect(result.queries['Web of Science']).toBe(queries['Web of Science']);
    expect(result.queries).not.toHaveProperty('CINAHL');
    expect(queries.Embase.query).toBe('old');
  });

  it.each(['LILACS', 'Web of Science'])('of one tab asked about: replaces a written or edited text (%s)', (name) => {
    const result = converted(queries, [tab(LIST, queries, name)], PUBMED, 'replace');
    if (!result.ok) throw new Error(result.reason);
    expect(result.filled).toEqual([name]);
    expect(result.left).toEqual([]);
    expect(result.queries[name]).toMatchObject({state: 'converted', base: BASE});
    expect(result.queries.Embase).toBe(queries.Embase);
  });

  it('writes under the name the query is stored with', () => {
    const stored = {'EMBASE.com': entry('old', 'converted', 'f1')};
    const result = converted(stored, tabsOf(['Embase'], stored), PUBMED, 'fill');
    expect(result.ok && Object.keys(result.queries)).toEqual(['EMBASE.com']);
  });

  it('says when notes stayed in PubMed', () => {
    const result = converted({}, tabsOf(['Embase'], {}), `PubMed:\n${PUBMED}\n\nThis was written with a librarian.`, 'fill');
    expect(result).toMatchObject({ok: true, notesLeft: true});
  });

  it('a PubMed text that cannot be read: where, and nothing written', () => {
    const result = converted(queries, tabsOf(LIST, queries), '(asthma[tiab]', 'fill');
    expect(result).toEqual({ok: false, reason: expect.stringMatching(/^Could not read the PubMed strategy near ".+"\. Nothing was changed\.$/)});
  });

  it('over a bound: which one, and nothing written', () => {
    const long = `${'a'.repeat(49_993)}[tiab]`;
    expect(convertFromPubmed(long, 'embase').ok).toBe(true);
    expect(converted({}, tabsOf(['Embase'], {}), long, 'fill')).toEqual({
      ok: false,
      reason: 'Nothing was converted. Embase: at most 50000 characters.',
    });

    const many = Object.fromEntries(Array.from({length: 20}, (_, at) => [`Base ${at}`, entry('a')]));
    expect(converted(many, tabsOf(['Embase'], many), PUBMED, 'fill')).toEqual({
      ok: false,
      reason: 'Nothing was converted. At most 20 databases can have a strategy of their own.',
    });
  });
});

describe('noticesOf', () => {
  const QUIET = {changed: false, marks: 0, headings: 0, words: false};

  it('a text converted from another PubMed query, or from one that cannot be read now, is out of date', () => {
    for (const state of ['converted', 'edited'] as const) {
      expect(noticesOf(entry('a', state, BASE), 'embase', BASE, PUBMED)).toEqual(QUIET);
      expect(noticesOf(entry('a', state, 'f1'), 'embase', BASE, PUBMED).changed).toBe(true);
      expect(noticesOf(entry('a', state, BASE), 'embase', null, '').changed).toBe(true);
    }
  });

  it('a text written by hand is never out of date, and nothing of it came from headings', () => {
    expect(noticesOf(entry("'asthma'/exp"), 'embase', BASE, PUBMED)).toEqual(QUIET);
    expect(noticesOf(entry('TITLE(asthma)'), 'scopus', BASE, PUBMED)).toEqual(QUIET);
    expect(noticesOf(entry('a'), null, null, '')).toEqual(QUIET);
  });

  it('counts the parts not converted', () => {
    const text = 'a ⟦not converted: 2020:2024[dp]⟧ AND ⟦not converted: english[la]⟧';
    expect(noticesOf(entry(text, 'converted', BASE), 'scopus', BASE, 'a').marks).toBe(2);
    expect(noticesOf(entry(text, 'converted', BASE), 'scopus', BASE, 'a').marks).toBe(2);
  });

  const headings = (query: string, target: 'embase' | 'lilacs') => noticesOf(entry(query, 'converted', BASE), target, BASE, PUBMED).headings;

  it('Embase: the headings in the text, whatever their form, and none in quotes or in a mark', () => {
    expect(headings("'asthma'/exp AND ('child'/de OR 'infant'/exp/mj OR 'adult'/mj) OR asthma/exp", 'embase')).toBe(5);
    expect(headings("'and/de facto':ti,ab,kw OR asthma:ti", 'embase')).toBe(0);
    expect(headings("asthma:ti NOT ⟦not converted: 'x'/exp⟧", 'embase')).toBe(0);
  });

  it('LILACS: the names, not the prefixes, and none in quotes or in a mark', () => {
    expect(headings('mh:"Asthma" AND mh:("Child" OR "Receptors (Cell)") AND mj:"Infant" AND tw:("lung" OR "air")', 'lilacs')).toBe(4);
    expect(headings('tw:"the mh: field" OR tw:asthma', 'lilacs')).toBe(0);
    expect(headings('tw:a AND ⟦not converted: mh:"X"⟧', 'lilacs')).toBe(0);
  });

  const words = (pubmed: string, query = 'x', target: 'scopus' | 'wos' | 'embase' = 'scopus') =>
    noticesOf(entry(query, 'converted', BASE), target, BASE, pubmed).words;

  it.each(['"Asthma"[mh]', 'asthma [MeSH Terms]', '“Asthma”[Mesh:noexp]', 'a[tiab] OR Asthma[majr]', '"Asthma"[MeSH Major Topic]', 'humans and asthma[mh]', '"Asthma"[mesh term]', 'asthma[ MH : noexp ]'])(
    'Scopus and Web of Science: headings became words (%s)',
    (pubmed) => {
      expect(words(pubmed)).toBe(true);
      expect(words(pubmed, 'x', 'wos')).toBe(true);
      expect(words(pubmed, 'x', 'embase')).toBe(false);
    },
  );

  it.each(['asthma[tiab]', '"Humans"[mh]', 'a[tiab] NOT ("Animals"[mh:noexp] NOT humans [mesh])', 'mesh[tiab]', ''])(
    'and not without one that did (%s)',
    (pubmed) => expect(words(pubmed)).toBe(false),
  );

  it('reads a long text without tags in one pass', () => {
    const long = 'word '.repeat(10_000);
    const start = performance.now();
    expect(words(long)).toBe(false);
    expect(words(`${long}[tiab] OR "Asthma"[mh]`)).toBe(true);
    // A generous ceiling: only a reader that starts again at each word would miss it.
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('a heading that stands in a mark did not become words', () => {
    expect(words('a[tiab] NOT "Letter"[mh]', 'a AND NOT ⟦not converted: "Letter"[mh]⟧')).toBe(false);
    expect(words('"Asthma"[mh] NOT "Letter"[mh]', 'a AND NOT ⟦not converted: "Letter"[mh]⟧')).toBe(true);
  });

  it('a marked heading met twice does not hide another that became words', () => {
    const twice = 'a AND NOT ⟦not converted: "Letter"[mh]⟧ AND NOT ⟦not converted: "Letter"[mh]⟧';
    expect(words('"Asthma"[mh] NOT "Letter"[mh]', twice)).toBe(true);
    expect(words('a[tiab] NOT "Letter"[mh] NOT letter [MeSH Terms]', 'a AND NOT ⟦not converted: "Letter"[mh]⟧')).toBe(false);
  });
});

describe('labelledQueries', () => {
  it('by name, each with where it came from', () => {
    expect(labelledQueries({b: entry('1', 'edited', 'f'), a: entry('2', 'converted', 'f'), B: entry('3')})).toEqual([
      ['B', '3'],
      ['a (converted from PubMed, not run on the site)', '2'],
      ['b (converted from PubMed, then edited, not run on the site)', '1'],
    ]);
  });
});
