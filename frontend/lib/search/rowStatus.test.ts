import {describe, expect, it} from 'vitest';

import type {SearchRow} from '@/services/searchService';
import {lastSearched, rowStatus, type RowStatus} from './rowStatus';

const row = (over: Partial<SearchRow> = {}): SearchRow => ({
  id: 's1',
  source: 'embase',
  source_label: null,
  searched_on: '2026-12-01',
  kind: 'database',
  platform: null,
  query_text: null,
  query_origin: 'pasted',
  limits_note: null,
  reported_count: 812,
  not_imported_reason: null,
  reading: null,
  skipped: [],
  imported: 812,
  refused: 0,
  files: [],
  import_run: null,
  register_run: null,
  not_found_count: 0,
  not_found: [],
  unreadable_count: 0,
  unreadable: [],
  created_at: '2026-12-01T10:00:00Z',
  created_by_name: 'Ana',
  corrected_at: null,
  withdrawn_at: null,
  withdrawn_by_name: null,
  strategy: null,
  can_change: false,
  ...over,
});

const run = (over: Partial<NonNullable<SearchRow['import_run']>>): SearchRow['import_run'] => ({
  sync_run_id: 'r1',
  status: 'completed',
  error_code: null,
  done: 1200,
  total: 4310,
  can_retry: false,
  ...over,
});

const file = (over: Partial<SearchRow['files'][number]>): SearchRow['files'][number] => ({
  file_name: 'embase-2.ris',
  imported: 500,
  refused: 0,
  complete: true,
  last_import: '2026-12-01T10:00:00Z',
  ...over,
});

describe('rowStatus', () => {
  it.each<[string, Partial<SearchRow>, string, string[], RowStatus['tone']]>([
    [
      'withdrawn',
      {withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia', not_found_count: 2},
      'Withdrawn by Bia on Dec 10, 2026',
      [],
      'plain',
    ],
    [
      'withdrawn by someone without a name',
      {withdrawn_at: '2026-12-10T12:00:00Z'},
      'Withdrawn by someone on Dec 10, 2026',
      [],
      'plain',
    ],
    [
      'copies of a record in one file, which are no fault of the import',
      {imported: 33, reported_count: 33, repeated: 1},
      '33 imported',
      ['1 of them is a further copy in the same file. Reporting counts the record once.'],
      'done',
    ],
    [
      'not imported with a reason',
      {reported_count: 37, imported: 0, not_imported_reason: 'no format prumo reads'},
      'Not imported: no format prumo reads',
      [],
      'plain',
    ],
    ['zero results', {reported_count: 0, imported: 0}, '0 results', [], 'plain'],
    ['queued', {imported: 0, import_run: run({status: 'pending', done: 0})}, 'Waiting to import', [], 'running'],
    ['importing', {import_run: run({status: 'running'})}, 'Importing 1,200 of 4,310', [], 'running'],
    ['stalled', {import_run: run({status: 'failed', error_code: 'IMPORT_STALE'})}, 'The import stopped answering', [], 'failed'],
    ['failed', {import_run: run({status: 'failed', error_code: 'NCBI_UNAVAILABLE'})}, 'The import stopped at 1,200 of 4,310', [], 'failed'],
    ['part', {imported: 500}, '500 of 812 imported', [], 'attention'],
    ['all', {}, '812 imported', [], 'done'],
    ['more than the site showed', {imported: 830}, '830 imported, more than the 812 the site showed', [], 'attention'],
    ['no count given', {reported_count: null, imported: 500}, '500 imported', [], 'done'],
    [
      'a file still incomplete and refused records',
      {imported: 500, refused: 3, files: [file({}), file({file_name: 'embase-3.ris', complete: false})]},
      '500 of 812 imported',
      ['3 records were refused', 'embase-3.ris is not complete'],
      'attention',
    ],
    [
      'some records not returned',
      {source: 'pubmed', imported: 810, not_found_count: 2, import_run: run({done: 812, total: 812})},
      '810 of 812 imported',
      ['PubMed did not return 2 records'],
      'attention',
    ],
    [
      'one record refused and one not returned',
      {source: 'pubmed', imported: 810, refused: 1, not_found_count: 1},
      '810 of 812 imported',
      ['1 record was refused', 'PubMed did not return 1 record'],
      'attention',
    ],
    [
      'studies the register did not return',
      {source: 'clinicaltrials', not_found_count: 2},
      '812 imported',
      ['ClinicalTrials.gov did not return 2 records'],
      'attention',
    ],
    [
      'one study the register did not return',
      {source: 'clinicaltrials', not_found_count: 1},
      '812 imported',
      ['ClinicalTrials.gov did not return 1 record'],
      'attention',
    ],
    [
      'a study not returned and one that could not be read',
      {source: 'clinicaltrials', reported_count: 30, imported: 28, not_found_count: 1, unreadable_count: 1},
      '28 of 30 imported',
      [
        'ClinicalTrials.gov did not return 1 record',
        '1 record came back from ClinicalTrials.gov but could not be read',
      ],
      'attention',
    ],
    [
      'records of PubMed that could not be read',
      {source: 'pubmed', imported: 810, unreadable_count: 1200},
      '810 of 812 imported',
      ['1,200 records came back from PubMed but could not be read'],
      'attention',
    ],
    [
      'a withdrawn search with a record that could not be read',
      {withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia', unreadable_count: 1},
      'Withdrawn by Bia on Dec 10, 2026',
      [],
      'plain',
    ],
    // Green would say that something came in.
    ['nothing imported and no count given', {reported_count: null, imported: 0}, '0 imported', [], 'plain'],
  ])('%s', (_name, over, text, notes, tone) => {
    expect(rowStatus(row(over))).toEqual({text, notes, tone});
  });

  it.each<[string, Partial<SearchRow>]>([
    ['refused', {refused: 1}],
    ['a file open', {files: [file({complete: false})]}],
    ['not returned', {not_found_count: 1}],
    ['not readable', {unreadable_count: 1}],
    ['nothing imported, one refused', {reported_count: null, imported: 0, refused: 1}],
  ])('any note asks for attention: %s', (_name, over) => {
    expect(rowStatus(row(over))).toMatchObject({tone: 'attention', notes: [expect.any(String)]});
  });

  it.each<[string, Partial<NonNullable<SearchRow['import_run']>>, RowStatus['tone']]>([
    ['under way', {status: 'running'}, 'running'],
    ['that stopped', {status: 'failed'}, 'failed'],
  ])('an import %s keeps its tone beside a note', (_name, over, tone) => {
    expect(rowStatus(row({import_run: run(over), not_found_count: 1})).tone).toBe(tone);
  });

  it('0 results has no colour', () => {
    expect(rowStatus(row({reported_count: 0, imported: 0})).tone).toBe('plain');
  });
});

describe('lastSearched', () => {
  it.each([
    ['2026-12-24', null],
    ['2026-11-25', null],
    ['2026-11-24', 'Last searched 1 month ago'],
    ['2026-01-24', 'Last searched 11 months ago'],
    ['2025-10-24', 'Last searched 14 months ago'],
    ['2027-03-02', null],
  ])('%s', (searchedOn, line) => {
    expect(lastSearched(searchedOn, '2026-12-24')).toBe(line);
  });
});
