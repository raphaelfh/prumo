/** The form of a search made elsewhere: its rules, and the two requests it becomes. */
import {z} from 'zod';

import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {localToday, MAX_QUERY_LENGTH, SEARCH_SOURCES, type ImportSearch} from '@/lib/search/sources';
import type {SearchLog, SearchRow} from '@/services/searchService';

/** The server's caps. */
export const MAX_LABEL_LENGTH = 200;
export const MAX_REASON_LENGTH = 2_000;
const MAX_COUNT = 2_147_483_647;

/** The fields a search has however it is written down. The name is asked only of `other`. */
export const searchFields = {
  source: z.enum(['', ...SEARCH_SOURCES]).refine((source): boolean => source !== '', {error: () => t('search', 'logNeedSource')}),
  name: z.string().max(MAX_LABEL_LENGTH),
  kind: z.enum(['database', 'register']),
  date: z
    .string()
    .min(1, {error: () => t('search', 'needDate')})
    // The input's `max` only limits the picker: a typed date gets past it.
    .refine((date) => date <= localToday(), {error: () => t('search', 'futureDate')}),
};

export const logSearchSchema = z
  .object({
    ...searchFields,
    query: z.string(),
    notKept: z.boolean(),
    outcome: z
      .enum(['', 'files', 'zero', 'notImported'])
      .refine((outcome): boolean => outcome !== '', {error: () => t('search', 'logNeedOutcome')}),
    count: z.string(),
    reason: z.string().max(MAX_REASON_LENGTH),
  })
  .superRefine((values, context) => {
    const refuse = (path: string, message: string) => context.addIssue({code: 'custom', path: [path], message});
    if (values.source === 'other' && !values.name.trim()) refuse('name', t('search', 'needName'));
    if (!values.notKept) {
      if (!values.query.trim()) refuse('query', t('search', 'logNeedQuery'));
      // Counted in code points, as the server does; a pasted strategy is never cut.
      else if ([...values.query].length > MAX_QUERY_LENGTH) {
        refuse('query', fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')}));
      }
    }
    const count = Number(values.count);
    if (values.outcome !== 'zero' && values.count && !(Number.isInteger(count) && count >= 1 && count <= MAX_COUNT)) {
      refuse('count', t('search', 'logBadCount'));
    }
    if (values.outcome === 'notImported' && !values.reason.trim()) refuse('reason', t('search', 'logNeedReason'));
  });

export type LogSearchForm = z.infer<typeof logSearchSchema>;

export function emptyLogValues(): LogSearchForm {
  return {
    source: '',
    name: '',
    kind: 'database',
    date: localToday(),
    query: '',
    notKept: false,
    outcome: '',
    count: '',
    reason: '',
  };
}

/** *Log it again*: what the row kept of its search, run again today. */
export function logValuesOf(row: SearchRow): LogSearchForm {
  return {
    ...emptyLogValues(),
    source: row.source,
    name: row.source_label ?? '',
    kind: row.kind,
    query: row.query_text ?? '',
    notKept: row.query_text === null,
  };
}

/** What both requests say of the search. `source` is chosen once the schema passed. */
function identity(values: LogSearchForm) {
  return {
    source: values.source as SearchLog['source'],
    searched_on: values.date,
    ...(values.source === 'other' && {source_label: values.name.trim(), kind: values.kind}),
    ...(!values.notKept && {query_text: values.query}),
  };
}

/** A search that brings no records. */
export function toSearchLog(values: LogSearchForm): SearchLog {
  if (values.outcome === 'zero') return {...identity(values), reported_count: 0};
  return {
    ...identity(values),
    ...(values.count && {reported_count: Number(values.count)}),
    not_imported_reason: values.reason.trim(),
  };
}

/** The search the first file makes. */
export function toFileSearch(values: LogSearchForm): ImportSearch {
  return {...identity(values), ...(values.count && {reported_count: Number(values.count)})};
}
