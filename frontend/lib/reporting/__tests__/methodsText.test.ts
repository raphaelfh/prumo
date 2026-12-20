import {describe, expect, it} from 'vitest';

import {buildMethodsText, type MethodsFacts} from '@/lib/reporting/methodsText';

const COUNTS = {
  identified: [{source: 'pubmed', count: 10}],
  identified_total: 10,
  duplicates_removed: 2,
  screened: 8,
  externally_selected: 2,
  externally_selected_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
};

const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [{basis: 'doi', count: 1}, {basis: 'matched_at_import', count: 1}],
  title_abstract_reviewers: 2,
  full_text_reviewers: 2,
  arbitrators: 1,
  full_text_in_progress: false,
  reports_not_retrieved: 1,
  external_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
  counts: COUNTS,
} as unknown as MethodsFacts;

const NO_AI = 'No AI pre-screening is recorded.';

describe('buildMethodsText', () => {
  it('states sources with import dates, deduplication, reviewers and retrieval', () => {
    const text = buildMethodsText(FACTS, NO_AI);
    expect(text).toContain('PubMed (n = 10, imported Nov 1, 2026 to Nov 3, 2026)');
    expect(text).toContain('Records identified: 10');
    expect(text).toContain('Records screened: 8');
    expect(text).toContain('2 duplicates were removed (DOI: 1, matched at import: 1)');
    expect(text).toContain('Each title and abstract was screened by 2 reviewers');
    expect(text).toContain('Each full text was assessed by 2 reviewers');
    expect(text).toContain('Disagreements were resolved by an arbitrator');
    expect(text).toContain('1 report could not be retrieved');
    expect(text).toContain('2 reports were selected outside prumo (Registry, 2 reports, selected Dec 1, 2026)');
    expect(text).toContain(`AI use: ${NO_AI}`);
  });

  it('uses the singular forms', () => {
    const one = {
      ...FACTS,
      sources: [{source: 'ris', count: 1, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-01T09:00:00Z'}],
      dedup_bases: [{basis: 'pmid', count: 1}],
      title_abstract_reviewers: 1,
      arbitrators: 0,
      counts: {...COUNTS, duplicates_removed: 1, externally_selected: 1,
        externally_selected_groups: [{source: 'Registry', selected_on: null, count: 1}]},
      external_groups: [{source: 'Registry', selected_on: null, count: 1}],
    } as unknown as MethodsFacts;
    const text = buildMethodsText(one, NO_AI);
    expect(text).toContain('RIS (n = 1, imported Nov 1, 2026)');
    expect(text).toContain('1 duplicate was removed (PMID: 1)');
    expect(text).toContain('Each title and abstract was screened by 1 reviewer.');
    expect(text).toContain('1 report was selected outside prumo (Registry, 1 report)');
    expect(text).not.toContain('Disagreements');
  });

  it('says nothing about disagreements with one reviewer, or without an arbitrator', () => {
    const solo = {...FACTS, title_abstract_reviewers: 1, full_text_reviewers: 1} as unknown as MethodsFacts;
    expect(buildMethodsText(solo, NO_AI)).not.toContain('Disagreements');
    const none = {...FACTS, arbitrators: 0} as unknown as MethodsFacts;
    expect(buildMethodsText(none, NO_AI)).not.toContain('Disagreements');
  });

  it('prints "not recorded" for every fact with no stored row', () => {
    const empty = {...FACTS, sources: [], dedup_bases: [], title_abstract_reviewers: null,
      full_text_reviewers: null, reports_not_retrieved: null, external_groups: []} as unknown as MethodsFacts;
    const text = buildMethodsText(empty, NO_AI);
    expect(text).toContain('Sources and import dates: not recorded.');
    expect(text).toContain('Deduplication: not recorded.');
    expect(text).toContain('Reviewers per record: not recorded.');
    expect(text).toContain('Full-text retrieval: not recorded.');
    expect(text).not.toContain('External selection');
  });

  it('reports no duplicates, and flags full-text screening still in progress', () => {
    const f = {...FACTS, dedup_bases: [], full_text_in_progress: true, reports_not_retrieved: 0,
      counts: {...COUNTS, duplicates_removed: 0}} as unknown as MethodsFacts;
    const text = buildMethodsText(f, NO_AI);
    expect(text).toContain('Deduplication: no duplicates were removed.');
    expect(text).toContain('Full-text retrieval: every report sought was retrieved.');
    expect(text).toContain('Full-text screening was still in progress');
  });

  it('keeps the AI statement paragraphs as given', () => {
    const text = buildMethodsText(FACTS, 'First paragraph.\n\nSecond paragraph.');
    expect(text).toContain('AI use: First paragraph.\n\nSecond paragraph.');
  });

  it('never mentions pending, conflict or disagreement counts', () => {
    const text = buildMethodsText(FACTS, NO_AI);
    expect(text).not.toMatch(/pending|in conflict|\d+ conflicts?|\d+ disagreements?/i);
  });
});
