import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  emptySearchDraft,
  isSearchDraftReady,
  SEARCH_SOURCES,
  searchDraftProblem,
  searchSourceLabel,
  toImportSearch,
  type SearchDraft,
} from '@/lib/search/sources';

const draft = (over: Partial<SearchDraft>): SearchDraft => ({
  source: 'embase', label: '', kind: 'database', searchedOn: '2026-12-20', query: '', ...over,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('searchSourceLabel', () => {
  it('names each of the nine sources, other last', () => {
    expect(SEARCH_SOURCES.map((source) => searchSourceLabel(source))).toEqual([
      'PubMed', 'Embase', 'CENTRAL', 'Scopus', 'Web of Science', 'LILACS', 'ICTRP', 'ClinicalTrials.gov', 'Other',
    ]);
  });

  it('gives the label of other, and only of other', () => {
    expect(searchSourceLabel('other', 'PsycINFO')).toBe('PsycINFO');
    expect(searchSourceLabel('embase', null)).toBe('Embase');
  });
});

describe('emptySearchDraft', () => {
  it.each([
    ['America/Sao_Paulo', '2026-12-23'],
    ['Asia/Tokyo', '2026-12-24'],
  ])('starts today in the time zone of the person (%s)', (zone, today) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers({now: new Date('2026-12-24T01:00:00Z')});

    expect(emptySearchDraft('embase')).toEqual(draft({searchedOn: today}));
    expect(emptySearchDraft(null).source).toBeNull();
    expect(emptySearchDraft().source).toBeUndefined();
  });
});

describe('toImportSearch', () => {
  it('is null when no source is picked', () => {
    expect(toImportSearch(draft({source: null, label: 'x', query: 'y'}))).toBeNull();
  });

  it('sends the name and the kind only with other', () => {
    expect(toImportSearch(draft({label: 'PsycINFO', kind: 'register'}))).toEqual({
      source: 'embase', searched_on: '2026-12-20',
    });
    expect(toImportSearch(draft({source: 'other', label: ' PsycINFO ', kind: 'register'}))).toEqual({
      source: 'other', source_label: 'PsycINFO', kind: 'register', searched_on: '2026-12-20',
    });
  });

  it('sends the query as written, and none when it is blank', () => {
    expect(toImportSearch(draft({query: ' \n'}))).not.toHaveProperty('query_text');
    expect(toImportSearch(draft({query: ' a AND b\n'}))).toHaveProperty('query_text', ' a AND b\n');
  });
});

describe('isSearchDraftReady', () => {
  it.each([
    [draft({source: null, searchedOn: ''}), null],
    [draft({}), null],
    [draft({searchedOn: ''}), 'Pick the date of the search.'],
    [draft({source: 'other', label: ' '}), 'Write the name of the source.'],
    [draft({source: 'other', label: 'PsycINFO'}), null],
    [draft({searchedOn: '2026-12-24'}), null],
    [draft({searchedOn: '2026-12-25'}), 'The date of the search cannot be in the future.'],
    [draft({source: null, searchedOn: '2026-12-25'}), null],
    // Counted in code points, as the server does.
    [draft({searchedOn: '2026-12-24', query: '𝛼'.repeat(50_000)}), null],
    [
      draft({searchedOn: '2026-12-24', query: 'a'.repeat(50_001)}),
      'This query is longer than 50,000 characters, the most one search can take. Shorten it.',
    ],
  ])('%j misses: %s', (value, problem) => {
    vi.useFakeTimers({now: new Date(2026, 11, 24, 12)});

    expect(searchDraftProblem(value)).toBe(problem);
    expect(isSearchDraftReady(value)).toBe(problem === null);
  });
});
