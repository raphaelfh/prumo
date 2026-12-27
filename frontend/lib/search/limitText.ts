/** The limits of a strategy in words. */
import {t} from '@/lib/copy';
import type {Limits} from '@/lib/search/limitOver';

export const LIMIT_COPY = {
  dates: 'limitDates',
  languages: 'limitLanguage',
  types: 'limitType',
  humans: 'limitHumans',
} as const;

/** What an applied limit keeps, in words; humans has nothing to add to its name. */
export function limitDetail(kind: keyof Limits, limits: Limits): string {
  if (kind === 'languages') return (limits.languages?.languages ?? []).map((name) => t('strategy', name)).join(', ');
  if (kind === 'types') return (limits.types?.types ?? []).join(', ');
  const {from_date: from, to_date: to} = (kind === 'dates' && limits.dates) || {};
  return [from && `${t('strategy', 'from')} ${from}`, to && `${t('strategy', 'to')} ${to}`].filter(Boolean).join(' ');
}
