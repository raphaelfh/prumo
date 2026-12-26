/** What a row of the searches list says about where its records are. */
import {t} from '@/lib/copy';
import {formatCalendarDate, formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {searchSourceLabel} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';

export interface RowStatus {
  text: string;
  /** What else is wrong with the records, one line each. */
  notes: string[];
}

const number = (n: number) => n.toLocaleString('en-US');

/** The line for the records a source did not return: the row's note and its details say the same. */
export function notReturned(source: string, count: number): string {
  return count === 1
    ? fill(t('search', 'statusNotReturnedOne'), {source})
    : fill(t('search', 'statusNotReturned'), {source, n: number(count)});
}

/** The line for the records that came back in a form prumo cannot read, in both places too. */
export function notRead(source: string, count: number): string {
  return count === 1
    ? fill(t('search', 'statusUnreadableOne'), {source})
    : fill(t('search', 'statusUnreadable'), {source, n: number(count)});
}

function statusText(row: SearchRow): string {
  const run = row.import_run;
  if (run?.status === 'pending') return t('search', 'statusQueued');
  if (run?.status === 'running' || run?.status === 'failed') {
    if (run.error_code === 'IMPORT_STALE') return t('search', 'statusStalled');
    const key = run.status === 'running' ? 'statusImporting' : 'statusFailed';
    return fill(t('search', key), {done: number(run.done), total: number(run.total)});
  }
  const {imported, reported_count: count, not_imported_reason: reason} = row;
  if (imported === 0 && reason) return fill(t('search', 'statusNotImported'), {reason});
  if (imported === 0 && count === 0) return t('search', 'statusZero');
  if (count === null || imported === count) return fill(t('search', 'statusAll'), {imported: number(imported)});
  const key = imported < count ? 'statusPart' : 'statusMore';
  return fill(t('search', key), {imported: number(imported), count: number(count)});
}

export function rowStatus(row: SearchRow): RowStatus {
  if (row.withdrawn_at) {
    const text = fill(t('search', 'withdrawnBy'), {
      name: row.withdrawn_by_name ?? t('search', 'someone'),
      date: formatLocalDate(row.withdrawn_at),
    });
    return {text, notes: []};
  }
  const notes: string[] = [];
  if (row.refused > 0) {
    notes.push(
      row.refused === 1 ? t('search', 'statusRefusedOne') : fill(t('search', 'statusRefused'), {n: number(row.refused)}),
    );
  }
  for (const file of row.files) {
    if (!file.complete) {
      notes.push(fill(t('search', 'statusFileOpen'), {file: file.file_name ?? t('search', 'unnamedFile')}));
    }
  }
  const source = searchSourceLabel(row.source, row.source_label);
  if (row.not_found_count > 0) notes.push(notReturned(source, row.not_found_count));
  if (row.unreadable_count > 0) notes.push(notRead(source, row.unreadable_count));
  return {text: statusText(row), notes};
}

/** The row shows its import queued, running or finished. */
export function importUnderWay(row: SearchRow): boolean {
  return row.import_run !== null && row.import_run.status !== 'failed';
}

/** How long ago a source was searched, in whole months; both dates are `YYYY-MM-DD`. */
export function lastSearched(searchedOn: string, today: string): string {
  const [year, month, day] = searchedOn.split('-').map(Number);
  const [nowYear, nowMonth, nowDay] = today.split('-').map(Number);
  const months = (nowYear - year) * 12 + (nowMonth - month) - (nowDay < day ? 1 : 0);
  if (months < 1) return fill(t('search', 'lastSearchedOn'), {date: formatCalendarDate(searchedOn)});
  if (months === 1) return t('search', 'lastSearchedOne');
  return fill(t('search', 'lastSearchedMonths'), {n: months});
}
