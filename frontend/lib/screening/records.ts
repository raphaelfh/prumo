/**
 * The screening records as pure functions over the records read (`ScreeningRecordRow`): whose
 * queue a row is in, who may only read, the lists' search, filter and order, and the CSV export.
 */
import type {components} from '@/types/api/schema';

import {needsPdf, type PdfFilter} from './pdfFilter';

type Row = components['schemas']['ScreeningRecordRow'];

export type RecordStatus = Row['status'];

/**
 * Whether the record waits for my answer in the queue: a possible duplicate and a record selected
 * elsewhere wait outside it, in All.
 */
export function inMyQueue(row: Row): boolean {
  return row.status === 'to_screen' && !row.held_as_duplicate && !row.selected_elsewhere;
}

type Roles = {can_manage: boolean; can_review: boolean; can_arbitrate: boolean};

/** A viewer: no role flag set, so nothing to answer or to add. */
export function isReadOnly(roles: Roles): boolean {
  return !roles.can_manage && !roles.can_review && !roles.can_arbitrate;
}

function contains(haystack: string | null, needle: string): boolean {
  return haystack !== null && haystack.toLowerCase().includes(needle);
}

function matchesSearch(row: Row, needle: string): boolean {
  return [row.title, row.first_author, row.journal_title, row.pmid, row.doi].some((field) =>
    contains(field, needle),
  );
}

/** The rows a list shows: what the search text names, of those with a PDF or still in need of one where `pdf` says so. */
export function filterRecords(rows: Row[], {search, pdf}: {search: string; pdf: PdfFilter | null}): Row[] {
  const needle = search.trim().toLowerCase();
  return rows.filter(
    (row) => (needle === '' || matchesSearch(row, needle)) && (pdf === null || (pdf === 'attached' ? row.has_pdf : needsPdf(row))),
  );
}

export function inQueueOrder(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => a.queue_rank - b.queue_rank);
}

/** What is to resolve, in both phases, title/abstract first and each in the queue's order. */
export function secondLookRows(
  titleAbstract: Row[] = [],
  fullText: Row[] = [],
  differences: readonly {assignment_id: string}[] = [],
): Row[] {
  const byAi = new Set(differences.map((one) => one.assignment_id));
  return [titleAbstract, fullText].flatMap((rows) =>
    inQueueOrder(rows.filter((row) => row.status === 'conflict' || byAi.has(row.assignment_id))),
  );
}

/** The §5 row fields in wire order, except `phase` (a phase export needs no phase column) and `held_as_duplicate` and `selected_elsewhere` (passing states of the queue); the records payload carries no abstract. */
export const RECORD_CSV_COLUMNS: readonly (keyof Row)[] = [
  'article_id', 'assignment_id', 'queue_rank', 'title', 'first_author', 'publication_year', 'journal_title',
  'pmid', 'doi', 'ingestion_source', 'has_pdf', 'status', 'my_decision', 'my_exclusion_reason', 'outcome',
  'outcome_exclusion_reason', 'outcome_kind', 'ta_outcome', 'ta_outcome_kind', 'ta_reviewer_count',
];

/** A full-text excluded report with its reason: the PRISMA "reports excluded" list. */
const EXCLUDED_REPORT_CSV_COLUMNS: readonly (keyof Row)[] = [
  'title', 'first_author', 'publication_year', 'journal_title', 'pmid', 'doi', 'outcome_exclusion_reason',
];

/** A spreadsheet reads a cell starting with one of these as a formula. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

function csvField(value: Row[keyof Row]): string {
  if (value === null) return '';
  const text = typeof value === 'string' && FORMULA_LEAD.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * RFC 4180: quoted when a field holds `,`, `"` or a newline; CRLF line breaks.
 * A string cell that would open as a formula gets a leading `'` first.
 */
function toCsv(columns: readonly (keyof Row)[], rows: Row[]): string {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((column) => csvField(row[column])).join(','));
  return lines.join('\r\n');
}

export function recordsToCsv(rows: Row[]): string {
  return toCsv(RECORD_CSV_COLUMNS, rows);
}

/** Every excluded report in `rows` (the full-text read), whatever the view or selection. */
export function excludedReportsCsv(rows: Row[]): string {
  return toCsv(EXCLUDED_REPORT_CSV_COLUMNS, rows.filter((row) => row.status === 'excluded'));
}
