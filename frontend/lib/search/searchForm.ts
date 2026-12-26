/** The forms of a search: its rules, and the requests they become. */
import type {FieldErrors, FieldValues, Path, UseFormReturn} from 'react-hook-form';
import {z} from 'zod';

import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {localToday, MAX_QUERY_LENGTH, SEARCH_SOURCES, type ImportSearch} from '@/lib/search/sources';
import type {SearchCorrection, SearchLog, SearchRow} from '@/services/searchService';

/** The server's caps. */
export const MAX_LABEL_LENGTH = 200;
export const MAX_REASON_LENGTH = 2_000;
const MAX_COUNT = 2_147_483_647;

/** Each form's fields, as they stand on screen. */
export const LOG_FIELD_ORDER = ['source', 'name', 'kind', 'date', 'query', 'outcome', 'reason', 'count'] as const;
export const CORRECT_FIELD_ORDER = ['source', 'name', 'kind', 'platform', 'date', 'query', 'limits', 'count'] as const;

/**
 * For a refused submit of a form with `shouldFocusError: false`: react-hook-form
 * focuses errors in the order the fields registered, and the name and kind register
 * only once `other` is chosen.
 */
export const focusFirstError =
  <T extends FieldValues>(form: UseFormReturn<T>, order: readonly Path<T>[]) =>
  (errors: FieldErrors<T>) => {
    const first = order.find((field) => errors[field]);
    if (first) form.setFocus(first);
  };

/** `kept` is the date a row already has, which stands even when it is ahead of this person's day. */
const searchDate = (kept?: string) =>
  z
    .string()
    .min(1, {error: () => t('search', 'needDate')})
    // The input's `max` only limits the picker: a typed date gets past it.
    .refine((date) => date === kept || date <= localToday(), {error: () => t('search', 'futureDate')});

/** The fields a search has however it is written down. The name is asked only of `other`. */
export const searchFields = {
  source: z.enum(['', ...SEARCH_SOURCES]).refine((source): boolean => source !== '', {error: () => t('search', 'logNeedSource')}),
  name: z.string().max(MAX_LABEL_LENGTH),
  kind: z.enum(['database', 'register']),
  date: searchDate(),
};

/** Counted in code points, as the server does; a pasted strategy is never cut. */
const queryTooLong = (query: string) =>
  [...query].length > MAX_QUERY_LENGTH
    ? fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')})
    : null;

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
      const tooLong = queryTooLong(values.query);
      if (tooLong) refuse('query', tooLong);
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

/** The eight fields the server lets a logged search change. Empty text stands for no value. */
export const correctSearchSchema = (kept: {date: string}) =>
  z
    .object({
      ...searchFields,
      date: searchDate(kept.date),
      platform: z.string().max(MAX_LABEL_LENGTH),
      query: z.string(),
      limits: z.string().max(MAX_REASON_LENGTH),
      count: z.string(),
    })
    .superRefine((values, context) => {
      const refuse = (path: string, message: string) => context.addIssue({code: 'custom', path: [path], message});
      if (values.source === 'other' && !values.name.trim()) refuse('name', t('search', 'needName'));
      const tooLong = queryTooLong(values.query);
      if (tooLong) refuse('query', tooLong);
      const count = Number(values.count);
      if (values.count.trim() && !(Number.isInteger(count) && count >= 0 && count <= MAX_COUNT)) {
        refuse('count', t('search', 'correctBadCount'));
      }
    });

export type CorrectSearchForm = z.infer<ReturnType<typeof correctSearchSchema>>;

export function correctValuesOf(row: SearchRow): CorrectSearchForm {
  return {
    source: row.source,
    name: row.source_label ?? '',
    kind: row.kind,
    platform: row.platform ?? '',
    date: row.searched_on,
    query: row.query_text ?? '',
    limits: row.limits_note ?? '',
    count: row.reported_count === null ? '' : String(row.reported_count),
  };
}

/** The values as they are compared: trimmed, the count as a number. */
function plain(values: CorrectSearchForm) {
  return {
    ...values,
    name: values.name.trim(),
    platform: values.platform.trim(),
    query: values.query.trim(),
    limits: values.limits.trim(),
    count: values.count.trim() ? Number(values.count) : null,
  };
}

/** Only what differs from `kept`. The name and kind go with `other` alone, both when it is entered. */
export function toSearchCorrection(values: CorrectSearchForm, kept: CorrectSearchForm): SearchCorrection {
  const now = plain(values);
  const before = plain(kept);
  const changed = (field: keyof CorrectSearchForm) => now[field] !== before[field];
  const other = now.source === 'other';
  const entering = other && changed('source');
  return {
    ...(changed('source') && {source: now.source as SearchCorrection['source']}),
    ...(other && (entering || changed('name')) && {source_label: now.name}),
    ...(other && (entering || changed('kind')) && {kind: now.kind}),
    ...(changed('platform') && {platform: now.platform || null}),
    ...(changed('date') && {searched_on: now.date}),
    // Sent as it was pasted.
    ...(changed('query') && {query_text: now.query ? values.query : null}),
    ...(changed('limits') && {limits_note: now.limits || null}),
    ...(changed('count') && {reported_count: now.count}),
  };
}
