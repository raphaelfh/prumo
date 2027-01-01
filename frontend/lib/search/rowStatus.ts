/** What a row of the searches list says about where its records are. */
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {searchSourceLabel} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';

/** What the colour and the icon of a source's state say again. `done`: the import ended whole, never that the search was good. */
export type SourceTone = 'planned' | 'running' | 'done' | 'attention' | 'failed' | 'plain';

export interface RowStatus {
  text: string;
  /** What else is wrong with the records, one line each. */
  notes: string[];
  tone: Exclude<SourceTone, 'planned'>;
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

/** Why Reporting counts fewer records than came in. An earlier server does not send the figure. */
export function repeatedNotes({repeated = 0}: {repeated?: number}): string[] {
  if (repeated === 0) return [];
  return [repeated === 1 ? t('search', 'statusRepeatedOne') : fill(t('search', 'statusRepeated'), {n: number(repeated)})];
}

/** The words and their tone, decided together so that the two never part. */
function statusOf(row: SearchRow): Omit<RowStatus, 'notes'> {
  const run = row.import_run;
  if (run?.status === 'pending') return {text: t('search', 'statusQueued'), tone: 'running'};
  if (run?.status === 'running' || run?.status === 'failed') {
    if (run.error_code === 'IMPORT_STALE') return {text: t('search', 'statusStalled'), tone: 'failed'};
    const running = run.status === 'running';
    const words = t('search', running ? 'statusImporting' : 'statusFailed');
    return {
      text: fill(words, {done: number(run.done), total: number(run.total)}),
      tone: running ? 'running' : 'failed',
    };
  }
  const {imported, reported_count: count, not_imported_reason: reason} = row;
  if (imported === 0 && reason) return {text: fill(t('search', 'statusNotImported'), {reason}), tone: 'plain'};
  if (imported === 0 && count === 0) return {text: t('search', 'statusZero'), tone: 'plain'};
  if (count === null || imported === count) {
    const text = fill(t('search', 'statusAll'), {imported: number(imported)});
    return {text, tone: imported === 0 ? 'plain' : 'done'};
  }
  const key = imported < count ? 'statusPart' : 'statusMore';
  return {text: fill(t('search', key), {imported: number(imported), count: number(count)}), tone: 'attention'};
}

export function rowStatus(row: SearchRow): RowStatus {
  if (row.withdrawn_at) {
    const text = fill(t('search', 'withdrawnBy'), {
      name: row.withdrawn_by_name ?? t('search', 'someone'),
      date: formatLocalDate(row.withdrawn_at),
    });
    return {text, notes: [], tone: 'plain'};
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
  const {text, tone} = statusOf(row);
  // An import under way or stopped says more than its notes.
  const asks = notes.length > 0 && tone !== 'running' && tone !== 'failed';
  // Copies are no fault of the import: they change no colour.
  return {text, notes: [...repeatedNotes(row), ...notes], tone: asks ? 'attention' : tone};
}

/** The row shows its import queued, running or finished. */
export function importUnderWay(row: SearchRow): boolean {
  return row.import_run !== null && row.import_run.status !== 'failed';
}

/** How long ago a source was searched, in whole months; both dates are `YYYY-MM-DD`. Under one month the row's date says it. */
export function lastSearched(searchedOn: string, today: string): string | null {
  const [year, month, day] = searchedOn.split('-').map(Number);
  const [nowYear, nowMonth, nowDay] = today.split('-').map(Number);
  const months = (nowYear - year) * 12 + (nowMonth - month) - (nowDay < day ? 1 : 0);
  if (months < 1) return null;
  if (months === 1) return t('search', 'lastSearchedOne');
  return fill(t('search', 'lastSearchedMonths'), {n: months});
}
