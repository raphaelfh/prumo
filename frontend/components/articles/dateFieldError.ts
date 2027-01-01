import {t} from '@/lib/copy';

export type DateField = 'publication_year' | 'publication_month' | 'publication_day';

const RANGES = {
  publication_year: [1600, 2500, 'yearRange'],
  publication_month: [1, 12, 'monthBetween'],
  publication_day: [1, 31, 'dayBetween'],
} as const;

/** Why one part of the publication date cannot be saved. Empty is valid: each part is optional. */
export function dateFieldError(field: DateField, value: string): string | undefined {
  if (!value?.trim()) return undefined;
  const num = parseInt(value.trim(), 10);
  if (isNaN(num)) return t('articles', 'validNumber');
  const [min, max, key] = RANGES[field];
  return num < min || num > max ? t('articles', key) : undefined;
}
