import {describe, expect, it} from 'vitest';

import {search} from '@/lib/copy/search';
import {searchGuide} from '@/lib/copy/searchGuide';
import {SOURCE_GUIDE} from '@/lib/search/sourceGuide';
import {SEARCH_SOURCES, searchSourceLabel, type SearchSource} from '@/lib/search/sources';

/** Spec §5: `other` takes the kind the person picks, database until then. */
const KINDS: Record<SearchSource, 'database' | 'register'> = {
  pubmed: 'database',
  embase: 'database',
  central: 'database',
  scopus: 'database',
  wos: 'database',
  lilacs: 'database',
  ictrp: 'register',
  clinicaltrials: 'register',
  other: 'database',
};

describe('SOURCE_GUIDE', () => {
  it.each(SEARCH_SOURCES)('%s has a label, a kind and a guide', (source) => {
    expect(searchSourceLabel(source)).not.toBe('');
    expect(SOURCE_GUIDE[source].kind).toBe(KINDS[source]);
  });

  it.each(SEARCH_SOURCES)('%s states no step or limit without a page, and only https', (source) => {
    const {steps, limit, page} = SOURCE_GUIDE[source];
    if (steps.length > 0 || limit) expect(page).not.toBeNull();
    for (const key of [...steps, ...(limit ? [limit] : []), ...(page ? [page.label] : [])]) {
      expect(searchGuide[key]).not.toBe('');
    }
    if (page) expect(page.url).toMatch(/^https:\/\//);
  });

  it('claims nothing about the quality of a search', () => {
    for (const text of [...Object.values(searchGuide), ...Object.values(search)]) {
      expect(text).not.toMatch(/optimi[sz]ed|validated|cochrane compliant/i);
    }
  });
});
