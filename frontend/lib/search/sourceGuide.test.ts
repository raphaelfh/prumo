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
    const {steps, limit, pages} = SOURCE_GUIDE[source];
    if (steps.length > 0 || limit) expect(pages).not.toHaveLength(0);
    for (const key of [...steps, ...(limit ? [limit] : []), ...pages.map((page) => page.label)]) {
      expect(searchGuide[key]).not.toBe('');
    }
    for (const page of pages) expect(page.url).toMatch(/^https:\/\//);
  });

  const said = (source: SearchSource) => SOURCE_GUIDE[source].steps.map((step) => searchGuide[step]);

  it('CENTRAL states the limit of its page and the cookies its export needs', () => {
    expect(SOURCE_GUIDE.central.limit && searchGuide[SOURCE_GUIDE.central.limit]).toBe('20,000 records per search');
    expect(said('central')[0]).toMatch(/Accept All/);
    expect(said('central').join(' ')).not.toMatch(/\btab\b/);
  });

  it('Web of Science says to include the abstracts, names no button for it, and cites both pages', () => {
    expect(said('wos')).toContain('Include the abstracts.');
    expect(said('wos').join(' ')).not.toMatch(/Full Record/);
    expect(SOURCE_GUIDE.wos.pages.map((page) => page.url)).toEqual([
      'https://library.bath.ac.uk/web-of-science-all-databases/saving',
      'https://library-guides.ucl.ac.uk/web-of-science/exporting',
    ]);
  });

  it('LILACS uses the labels of its page and promises no export of all results', () => {
    expect(said('lilacs')).toEqual(['Choose "Enviar resultado", then "Exportar seleção".', 'Choose RIS.']);
  });

  it('Scopus asks for the sign-in when the site does, after Export', () => {
    expect(said('scopus')).toEqual([
      'Select the documents and choose Export.',
      'Sign in when Scopus asks.',
      'Choose RIS and tick "Abstract and Keywords".',
      'Select Export.',
    ]);
  });

  it('claims nothing about the quality of a search', () => {
    for (const text of [...Object.values(searchGuide), ...Object.values(search)]) {
      expect(text).not.toMatch(/optimi[sz]ed|validated|cochrane compliant/i);
    }
  });
});
