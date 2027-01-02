import {describe, expect, it} from 'vitest';

import type {components} from '@/types/api/schema';

import {
  RECORD_CSV_COLUMNS,
  excludedReportsCsv,
  filterRecords,
  inMyQueue,
  inQueueOrder,
  isReadOnly,
  recordsToCsv,
  secondLookRows,
} from './records';

type Row = components['schemas']['ScreeningRecordRow'];

let seq = 0;
function row(overrides: Partial<Row> = {}): Row {
  seq += 1;
  return {
    article_id: `a-${seq}`,
    assignment_id: `as-${seq}`,
    phase: 'title_abstract',
    doi: null,
    first_author: null,
    has_pdf: false,
    held_as_duplicate: false,
    form_answers: false,
    selected_elsewhere: false,
    ingestion_source: null,
    journal_title: null,
    my_decision: null,
    my_exclusion_reason: null,
    outcome: null,
    outcome_exclusion_reason: null,
    outcome_kind: null,
    ta_outcome: null,
    ta_outcome_kind: null,
    ta_reviewer_count: null,
    pmid: null,
    publication_year: null,
    queue_rank: seq,
    status: 'to_screen',
    title: `Title ${seq}`,
    ...overrides,
  };
}

const MANAGER = {can_manage: true, can_review: true, can_arbitrate: true};
const CONSENSUS = {can_manage: false, can_review: true, can_arbitrate: true};
const REVIEWER = {can_manage: false, can_review: true, can_arbitrate: false};
const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false};

describe('isReadOnly', () => {
  it('is true only when no role flag is set', () => {
    expect(isReadOnly(VIEWER)).toBe(true);
    expect(isReadOnly(REVIEWER)).toBe(false);
    expect(isReadOnly(CONSENSUS)).toBe(false);
    expect(isReadOnly(MANAGER)).toBe(false);
    expect(isReadOnly({can_manage: true, can_review: false, can_arbitrate: false})).toBe(false);
    expect(isReadOnly({can_manage: false, can_review: false, can_arbitrate: true})).toBe(false);
  });
});

describe('filterRecords', () => {
  const sepsis = row({
    title: 'Early Sepsis care',
    first_author: 'Smith J',
    journal_title: 'Critical Care',
    pmid: '12345',
    doi: '10.1000/ABC',
    publication_year: 2019,
    my_decision: 'include',
    status: 'included',
    ingestion_source: 'pubmed',
  });
  const stroke = row({
    title: 'Stroke rehab',
    has_pdf: true,
    first_author: 'Jones K',
    journal_title: 'Neurology',
    publication_year: 2022,
    my_decision: 'exclude',
    my_exclusion_reason: 'Wrong population',
    status: 'excluded',
    ingestion_source: 'ris',
  });
  const unknown = row({
    title: 'Untitled cohort',
    publication_year: null,
    outcome_exclusion_reason: 'Wrong design',
    status: 'to_screen',
  });
  const rows = [sepsis, stroke, unknown];
  const ids = (rs: Row[]) => rs.map((r) => r.article_id);

  it('with no search and no filter keeps every record', () => {
    expect(ids(filterRecords(rows, {search: ' ', pdf: null}))).toEqual(ids(rows));
  });

  it.each([
    ['title', 'sepsis'],
    ['first_author', 'smith'],
    ['journal_title', 'critical'],
    ['pmid', '2345'],
    ['doi', '10.1000/abc'],
  ])('search matches %s case-insensitively', (_field, term) => {
    expect(ids(filterRecords(rows, {search: term, pdf: null}))).toEqual([sepsis.article_id]);
  });

  it('keeps the ones with or without a PDF, of what the search names', () => {
    expect(ids(filterRecords(rows, {search: '', pdf: 'attached'}))).toEqual([stroke.article_id]);
    expect(ids(filterRecords(rows, {search: '', pdf: 'missing'}))).toEqual([sepsis.article_id, unknown.article_id]);
    expect(ids(filterRecords(rows, {search: 'untitled', pdf: 'missing'}))).toEqual([unknown.article_id]);
  });
});

describe('inQueueOrder', () => {
  it('sorts by queue_rank and does not change its input', () => {
    const first = row({queue_rank: 1});
    const second = row({queue_rank: 2});
    const input = [second, first];
    expect(inQueueOrder(input)).toEqual([first, second]);
    expect(input).toEqual([second, first]);
  });
});

describe('secondLookRows', () => {
  it('has the conflicts, title/abstract first, each phase in queue order', () => {
    const [late, early, text] = [9, 2, 1].map((queue_rank) => row({status: 'conflict', queue_rank}));
    expect(secondLookRows([late, row(), early], [text, row({status: 'included'})])).toEqual([early, late, text]);
    expect(secondLookRows()).toEqual([]);
  });
});

describe('inMyQueue', () => {
  it('leaves out a possible duplicate, a record selected elsewhere and one that does not wait for me', () => {
    expect(inMyQueue(row())).toBe(true);
    expect(inMyQueue(row({held_as_duplicate: true}))).toBe(false);
    expect(inMyQueue(row({selected_elsewhere: true}))).toBe(false);
    expect(inMyQueue(row({status: 'waiting'}))).toBe(false);
  });

  it('a record is in the queue when an older server says nothing of duplicates', () => {
    const {held_as_duplicate: _unsaid, ...old} = row();
    expect(inMyQueue(old as Row)).toBe(true);
  });
});

describe('recordsToCsv', () => {
  it('exports the 20 wire fields in wire order, without abstract', () => {
    expect(RECORD_CSV_COLUMNS).toEqual([
      'article_id', 'assignment_id', 'queue_rank', 'title', 'first_author', 'publication_year', 'journal_title',
      'pmid', 'doi', 'ingestion_source', 'has_pdf', 'status', 'my_decision', 'my_exclusion_reason', 'outcome',
      'outcome_exclusion_reason', 'outcome_kind', 'ta_outcome', 'ta_outcome_kind', 'ta_reviewer_count',
    ]);
    expect(RECORD_CSV_COLUMNS).toHaveLength(20);
    expect(RECORD_CSV_COLUMNS).not.toContain('abstract');
  });

  it('names the AI as who decided, with no answer of a person', () => {
    const [, line] = recordsToCsv([row({status: 'excluded', outcome: 'exclude', outcome_kind: 'ai'})]).split('\r\n');
    expect(line).toContain(',excluded,,,exclude,,ai,');
  });

  it('writes a header, quotes per RFC 4180, null as empty, CRLF lines', () => {
    const r = row({
      article_id: 'x1',
      assignment_id: 'as1',
      queue_rank: 1,
      title: 'Sepsis, "early" care',
      first_author: 'Line\nbreak',
      publication_year: 2020,
      has_pdf: true,
      status: 'to_screen',
    });
    const lines = recordsToCsv([r]).split('\r\n');
    expect(lines[0]).toBe(RECORD_CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(
      'x1,as1,1,"Sepsis, ""early"" care","Line\nbreak",2020,,,,,true,to_screen,,,,,,,,',
    );
  });

  it.each([
    ['=', '=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
    ['+', '+1', "'+1"],
    ['-', '-2+3', "'-2+3"],
    ['@', '@SUM(A1)', "'@SUM(A1)"],
    ['tab', '\tcmd', "'\tcmd"],
    ['CR', '\rcmd', `"'\rcmd"`],
  ])('guards a string cell starting with %s against formula injection', (_lead, title, cell) => {
    const r = row({article_id: 'x2', title});
    const fields = recordsToCsv([r]).split('\r\n').slice(1).join('\r\n');
    expect(fields.startsWith(`x2,as-`)).toBe(true);
    expect(fields).toContain(`,${cell},`);
  });

  it('leaves a plain cell and a negative-looking number untouched', () => {
    const r = row({article_id: 'x3', title: 'Plain - title', publication_year: 2021});
    const line = recordsToCsv([r]).split('\r\n')[1];
    expect(line).toContain(',Plain - title,');
    expect(line).toContain(',2021,');
  });
});

describe('excludedReportsCsv', () => {
  it('has one row per excluded report with its reason', () => {
    const rows = [
      row({status: 'excluded', title: 'Out', outcome_exclusion_reason: 'Wrong outcome'}),
      row({status: 'included', title: 'In'}),
      row({status: 'not_retrieved', title: 'Gone'}),
    ];
    const lines = excludedReportsCsv(rows).split('\r\n');
    expect(lines[0]).toBe('title,first_author,publication_year,journal_title,pmid,doi,outcome_exclusion_reason');
    expect(lines).toHaveLength(2);
    expect(lines[1].startsWith('Out,')).toBe(true);
    expect(lines[1].endsWith(',Wrong outcome')).toBe(true);
  });

  it("writes an excluded title starting with = with a leading '", () => {
    const lines = excludedReportsCsv([
      row({status: 'excluded', title: '=HYPERLINK("x")', outcome_exclusion_reason: 'r'}),
    ]).split('\r\n');
    expect(lines[1].startsWith(`"'=HYPERLINK(""x"")",`)).toBe(true);
  });

  it('guards a reason starting with = too', () => {
    const lines = excludedReportsCsv([row({status: 'excluded', title: 'T', outcome_exclusion_reason: '=cmd'})]).split('\r\n');
    expect(lines[1].endsWith(",'=cmd")).toBe(true);
  });
});
