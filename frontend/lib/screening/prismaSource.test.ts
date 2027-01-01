import {describe, expect, it} from 'vitest';

import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {SEARCH_SOURCES} from '@/lib/search/sources';

describe('prismaSourceLabel', () => {
  it.each([...SEARCH_SOURCES, 'zotero', 'ris', 'manual'])('every search source and every channel has a name: %s', (source) => {
    const name = prismaSourceLabel(source);
    expect(name).not.toBe(source);
    expect(name).not.toBe('');
  });

  it('names an "other" source by the name it was given', () => {
    expect(prismaSourceLabel('other', 'PsycINFO')).toBe('PsycINFO');
  });

  it('keeps the four channel names', () => {
    expect(['pubmed', 'zotero', 'ris', 'manual'].map((s) => prismaSourceLabel(s))).toEqual(['PubMed', 'Zotero, source not recorded', 'Source not recorded', 'Manual']);
  });

  it('shows an unknown source as sent', () => {
    expect(prismaSourceLabel('hand_search')).toBe('hand_search');
    expect(prismaSourceLabel('toString')).toBe('toString');
  });
});
