/**
 * The search query of each database other than PubMed: the tabs they stand in, and what typing,
 * keeping and converting do to them. Pure: each function answers a new map and leaves the one given.
 *
 * A name is a person's text, so an entry is read with `entryOf` and written by spreading: `a[name]`
 * would read `constructor` off any object.
 */
import {t} from '@/lib/copy';
import {DATABASE_QUERIES, type FieldValue} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {PROTOCOL_RULES} from '@/lib/protocol/rules';
import {convertFromPubmed, fingerprint, isTarget, MARK, type Target} from '@/lib/search/convert/convert';
import {readTag} from '@/lib/search/convert/tags';
import {databaseId} from '@/lib/search/databaseId';
import {sourceOfName} from '@/lib/search/sourceNames';
import type {components} from '@/types/api/schema';

export type DatabaseQuery = Required<components['schemas']['DatabaseQuery']>;
export type DatabaseQueries = Record<string, DatabaseQuery>;

/** The field's value as what it is: the server answers the three states and no other. */
export const queriesIn = (value: FieldValue): DatabaseQueries => (value ?? {}) as DatabaseQueries;

export const entryOf = (queries: DatabaseQueries, name: string): DatabaseQuery | undefined =>
  Object.hasOwn(queries, name) ? queries[name] : undefined;

export interface QueryTab {
  /** Never `pubmed`, which is the page's first tab, and never that of another tab. */
  id: string;
  name: string;
  /** The name its query is stored under, which may be another spelling; null without a query. */
  entryKey: string | null;
  /** Whether the database is in the list of the protocol. */
  listed: boolean;
  /** What its query is converted to; null when prumo does not convert for it. */
  target: Target | null;
}

/** The databases of the list in its order, then every query left without a tab, so none is out of sight. */
export function tabsOf(databases: string[], queries: DatabaseQueries): QueryTab[] {
  const taken = new Set(['pubmed']);
  // The server keeps no order of the keys.
  const left = new Set(Object.keys(queries).sort());
  const tabOf = (id: string, name: string, entryKey: string | null, listed: boolean): QueryTab => {
    const {source} = sourceOfName(name);
    taken.add(id);
    if (entryKey !== null) left.delete(entryKey);
    return {id, name, entryKey, listed, target: isTarget(source) ? source : null};
  };
  const listed = databases.flatMap((written) => {
    const name = written.trim();
    const id = databaseId(name);
    if (!name || taken.has(id)) return [];
    const spellings = [...left].filter((key) => databaseId(key) === id);
    return [tabOf(id, name, spellings.find((key) => key === name) ?? spellings[0] ?? null, true)];
  });
  const unlisted = [...left].map((key) => {
    const id = databaseId(key);
    return tabOf(taken.has(id) ? `entry:${key}` : id, key, key, false);
  });
  return [...listed, ...unlisted];
}

/** The query a person cleared from a tab, by the id of the tab: a text pasted back still comes from PubMed. */
export type ClearedQueries = ReadonlyMap<string, ClearedQuery>;
interface ClearedQuery {
  tab: QueryTab;
  entry: DatabaseQuery;
}

/** The tabs, with the open one of an unlisted database that was just cleared still in its place. */
export function withCleared(tabs: QueryTab[], cleared: ClearedQuery | undefined): QueryTab[] {
  if (!cleared || cleared.tab.listed || tabs.some(({id}) => id === cleared.tab.id)) return tabs;
  const {name} = cleared.tab;
  const isAfter = (tab: QueryTab) => !tab.listed && tab.name > name;
  return [...tabs.filter((tab) => !isAfter(tab)), {...cleared.tab, entryKey: null}, ...tabs.filter(isAfter)];
}

const keyOf = (tab: QueryTab): string => tab.entryKey ?? tab.name;

/** What a person typed in a tab. A blank text removes the entry; `cleared` is what one removed before. */
export function typed(queries: DatabaseQueries, tab: QueryTab, text: string, cleared?: ClearedQuery): DatabaseQueries {
  const key = tab.entryKey ?? cleared?.tab.entryKey ?? tab.name;
  const stored = entryOf(queries, key);
  if (!text.trim()) return Object.fromEntries(Object.entries(queries).filter(([name]) => name !== key));
  if (stored?.query === text) return queries;
  const before = stored ?? cleared?.entry;
  const entry: DatabaseQuery =
    !before || before.state === 'written'
      ? {query: text, state: 'written', base: ''}
      : {query: text, state: 'edited', base: before.base};
  return {...queries, [key]: entry};
}

/** "Keep this text": it stands for the PubMed query of `base`, and no later conversion replaces it without asking. */
export function kept(queries: DatabaseQueries, tab: QueryTab, base: string): DatabaseQueries {
  const key = keyOf(tab);
  const before = entryOf(queries, key);
  return !before || before.state === 'written' ? queries : {...queries, [key]: {...before, state: 'edited', base}};
}

type Converted =
  | {
      ok: true;
      queries: DatabaseQueries;
      /** The names of the tabs, for the toast. */
      filled: string[];
      left: string[];
      /** Lines of the PubMed text that are no query stayed there. */
      notesLeft: boolean;
    }
  /** Nothing was written. `reason`: whole sentences, to show as they are. */
  | {ok: false; reason: string};

/**
 * The PubMed text converted into `tabs`. `fill` writes only where no person's text stands: an empty
 * tab or one still as it was converted. `replace` writes over any text, after the person was asked.
 */
export function converted(queries: DatabaseQueries, tabs: QueryTab[], pubmed: string, how: 'fill' | 'replace'): Converted {
  const base = fingerprint(pubmed) ?? '';
  const filled: string[] = [];
  const left: string[] = [];
  let next = queries;
  let notesLeft = false;
  for (const tab of tabs) {
    const key = keyOf(tab);
    const free = how === 'replace' || (entryOf(queries, key)?.state ?? 'converted') === 'converted';
    if (!tab.target || !free) {
      left.push(tab.name);
      continue;
    }
    const result = convertFromPubmed(pubmed, tab.target);
    if (!result.ok) return {ok: false, reason: fillCopy(t('protocolSearch', 'convertUnreadable'), {near: result.near})};
    next = {...next, [key]: {query: result.query, state: 'converted', base}};
    filled.push(tab.name);
    notesLeft ||= result.notesLeft;
  }
  const checked = PROTOCOL_RULES[DATABASE_QUERIES].safeParse(next);
  if (!checked.success) {
    return {ok: false, reason: fillCopy(t('protocolSearch', 'convertRefused'), {reason: checked.error.issues[0].message})};
  }
  return {ok: true, queries: next, filled, left, notesLeft};
}

const countOf = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** Of a text without its marks. A phrase in quotes may hold anything, so quotes are read first. */
const HEADINGS: Partial<Record<Target, (text: string) => number>> = {
  embase: (text) => countOf(text.replace(/'[^']*'/g, "''"), /\/(?:exp|de|mj)\b(?:\/mj\b)?/gi),
  lilacs: (text) =>
    (text.match(/"[^"]*"|\bm[hj]:\s*(?:"[^"]*"|\((?:[^()"]|"[^"]*")*\))/gi) ?? [])
      .filter((part) => !part.startsWith('"'))
      .reduce((sum, part) => sum + countOf(part, /"[^"]*"/g), 0),
};

const isHeading = (tag: string): boolean => {
  const read = readTag(tag);
  return read !== null && read !== 'marked' && read.field === 'mh';
};

/** The headings of a PubMed text that could have become words. Humans and Animals never do: they are marks. */
function headingNames(pubmed: string): string[] {
  const text = pubmed.replace(/[“”]/g, '"');
  let from = 0;
  return [...text.matchAll(/\[([^[\]]*)\]/g)].filter(([, tag]) => isHeading(tag)).flatMap((tag) => {
    const before = text.slice(from, tag.index).trimEnd();
    from = tag.index + tag[0].length;
    // Without quotes the name is what stands after the last operator.
    const bare = () => before.split(/[()[\]"]/).at(-1)?.split(/\b(?:and|or|not)\s/i).at(-1) ?? '';
    const name = before.endsWith('"') ? before.slice(before.lastIndexOf('"', before.length - 2) + 1, -1) : bare();
    return /^(?:humans?|animals?)$/i.test(name.trim()) ? [] : [name.trim().toLowerCase()];
  });
}

/** By name: the converter can mark one heading more than once. */
function headingsBecameWords(pubmed: string, marks: string[]): boolean {
  const marked = new Set(marks.flatMap((mark) => headingNames(mark.replace(/^⟦not converted: |⟧$/g, ''))));
  return headingNames(pubmed).some((name) => !marked.has(name));
}

interface QueryNotices {
  /** The PubMed query is no longer the one it was converted from, or cannot be read. */
  changed: boolean;
  /** Parts that were not converted. */
  marks: number;
  /** Embase: headings to check. LILACS: headings that search without their narrower terms. */
  headings: number;
  /** Scopus and Web of Science: headings became words. */
  words: boolean;
}

/** `todaysBase` is the `fingerprint` of `pubmed`, the PubMed text as it is now. */
export function noticesOf(entry: DatabaseQuery, target: Target | null, todaysBase: string | null, pubmed: string): QueryNotices {
  const marks = entry.query.match(MARK) ?? [];
  // A text written by hand came from no heading and from no PubMed query.
  if (entry.state === 'written') return {changed: false, marks: marks.length, headings: 0, words: false};
  return {
    changed: entry.base !== todaysBase,
    marks: marks.length,
    headings: (target && HEADINGS[target]?.(entry.query.replace(MARK, ' '))) ?? 0,
    words: (target === 'scopus' || target === 'wos') && headingsBecameWords(pubmed, marks),
  };
}

const ORIGINS = {converted: 'queryConverted', edited: 'queryEdited'} as const;

/** "Embase (converted from PubMed, not run on the site)", as the Word file has it (`labelled_queries`). */
export const queryLabel = (name: string, {state}: DatabaseQuery): string =>
  state === 'written' ? name : `${name} (${t('protocol', ORIGINS[state])})`;

/** Each database with where its query came from, and the query, by name. */
export const labelledQueries = (queries: DatabaseQueries): [label: string, query: string][] =>
  Object.keys(queries)
    .sort()
    .map((name) => [queryLabel(name, queries[name]), queries[name].query]);

/**
 * What to say of a query whose text is the same and whose state or base is not; null for any other.
 * The base alone reads as in the amendments table of the Word file (`rebased_queries`).
 */
export function changeInWords(name: string, before: DatabaseQuery, after: DatabaseQuery): string | null {
  if (before.query !== after.query) return null;
  if (before.state !== after.state) {
    const state = t('protocol', after.state === 'written' ? 'queryWritten' : ORIGINS[after.state]);
    return fillCopy(t('protocol', 'queryRestated'), {name, state});
  }
  return before.base === after.base ? null : fillCopy(t('protocol', 'queryRebased'), {name});
}
