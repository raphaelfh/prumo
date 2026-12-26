import {describe, expect, it} from 'vitest';

import {matchesSourceFilter, sourceChip} from '@/lib/articlesListDisplay';

describe('matchesSourceFilter', () => {
  it('matches a PubMed article case-insensitively', () => {
    expect(matchesSourceFilter('pubmed', ['PUBMED'])).toBe(true);
  });

  it('treats a missing source as MANUAL', () => {
    expect(matchesSourceFilter(null, ['MANUAL'])).toBe(true);
    expect(matchesSourceFilter(undefined, ['MANUAL'])).toBe(true);
  });

  it('rejects a source outside the selection', () => {
    expect(matchesSourceFilter('zotero', ['PUBMED'])).toBe(false);
  });

  it('matches a ClinicalTrials.gov study', () => {
    expect(matchesSourceFilter('clinicaltrials', ['CLINICALTRIALS'])).toBe(true);
  });

  it('matches RIS', () => {
    expect(matchesSourceFilter('RIS', ['RIS'])).toBe(true);
  });
});

describe('sourceChip', () => {
  it('writes the register in its own letters and any other source in capitals', () => {
    expect(sourceChip('clinicaltrials')).toBe('ClinicalTrials.gov');
    expect(['pubmed', 'RIS', null].map(sourceChip)).toEqual(['PUBMED', 'RIS', 'MANUAL']);
  });
});
