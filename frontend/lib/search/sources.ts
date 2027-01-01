/**
 * The search an import belongs to, as the import dialogs hold it: the sources a
 * person can name, the draft behind the fields and the request it becomes.
 */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {components} from '@/types/api/schema';

export type ImportSearch = components['schemas']['ImportSearch'];
export type SearchSource = NonNullable<ImportSearch['source']>;

/** A search the file dialogs are opened for: what is sent, and what the line that names it shows. */
export interface GivenSearch {
  search: ImportSearch;
  name: string;
  searchedOn: string;
}

const SOURCE_NAME_KEY = {
  pubmed: 'sourcePubmed',
  embase: 'sourceEmbase',
  central: 'sourceCentral',
  scopus: 'sourceScopus',
  wos: 'sourceWos',
  lilacs: 'sourceLilacs',
  ictrp: 'sourceIctrp',
  clinicaltrials: 'sourceClinicaltrials',
  other: 'sourceOther',
} as const satisfies Record<SearchSource, string>;

/** In the order they are offered: `other` last. */
export const SEARCH_SOURCES = Object.keys(SOURCE_NAME_KEY) as readonly SearchSource[];

/** A source's name; for `other`, the name the person gave it. */
export function searchSourceLabel(source: SearchSource, label?: string | null): string {
  return (source === 'other' && label) || t('search', SOURCE_NAME_KEY[source]);
}

/** The name of a source on its row in Sources: that of the site a person opens, searched or not. */
export function sourceRowName(source: SearchSource, label?: string | null): string {
  return source === 'ictrp' ? t('register', 'ictrpName') : searchSourceLabel(source, label);
}

/** The server's cap on the text of a search. */
export const MAX_QUERY_LENGTH = 50_000;

export interface SearchDraft {
  /** Null: several databases, or not recorded. Undefined: the person has not said yet. */
  source: SearchSource | null | undefined;
  /** The name of the source and its kind: used only with `other`. */
  label: string;
  kind: 'database' | 'register';
  /** `YYYY-MM-DD`, or empty. */
  searchedOn: string;
  query: string;
}

/** Today in the person's time zone, as `YYYY-MM-DD`. */
export function localToday(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function emptySearchDraft(source?: SearchSource | null): SearchDraft {
  return {source, label: '', kind: 'database', searchedOn: localToday(), query: ''};
}

/** What the import sends; null when no source is picked. */
export function toImportSearch(draft: SearchDraft): ImportSearch | null {
  if (!draft.source) return null;
  return {
    source: draft.source,
    searched_on: draft.searchedOn,
    ...(draft.source === 'other' && {source_label: draft.label.trim(), kind: draft.kind}),
    ...(draft.query.trim() && {query_text: draft.query}),
  };
}

/** What the draft still needs, said to the person; null when it can be sent. */
export function searchDraftProblem(draft: SearchDraft): string | null {
  if (draft.source === undefined) return t('search', 'needSource');
  if (draft.source === null) return null;
  if (draft.source === 'other' && !draft.label.trim()) return t('search', 'needName');
  if (!draft.searchedOn) return t('search', 'needDate');
  // The input's `max` only limits the picker: a typed date gets past it.
  if (draft.searchedOn > localToday()) return t('search', 'futureDate');
  // Counted in code points, as the server does; a pasted search text is never cut.
  return [...draft.query].length > MAX_QUERY_LENGTH
    ? fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')})
    : null;
}

export function isSearchDraftReady(draft: SearchDraft): boolean {
  return searchDraftProblem(draft) === null;
}

/** What the button that runs a checked PubMed query says. */
export function runLabel(count: number, running: boolean): string {
  if (running) return t('search', 'running');
  if (count === 0) return t('search', 'runZero');
  return count === 1 ? t('search', 'runOne') : fill(t('search', 'run'), {n: count.toLocaleString('en-US')});
}
