import { t } from '@/lib/copy';

/** A reviewer's name, or the plain word until the names are read: never an id. */
export function reviewerName(labelById: Record<string, string>, reviewerId: string): string {
  return labelById[reviewerId] ?? t('runs', 'reviewerUnnamed');
}
