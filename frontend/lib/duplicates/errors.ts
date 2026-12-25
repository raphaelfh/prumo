/**
 * The one wording of a duplicates failure. A mapped `ApiError.code` wins; else
 * a 403 is manager-only; else generic. A mapped key never carries a `{{…}}`
 * placeholder: this function fills nothing.
 */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {duplicates} from '@/lib/copy/duplicates';
import type {DuplicateConfirmNeeded} from '@/services/duplicateGroupsService';

type DuplicatesCopyKey = keyof typeof duplicates;

const CODE_TO_KEY: Record<string, DuplicatesCopyKey> = {
  DUPLICATE_HAS_REVIEW_WORK: 'errHasReviewWork',
  DUPLICATE_KEPT_IS_REMOVED: 'errKeptIsRemoved',
  DUPLICATE_GROUP_CHANGED: 'errGroupChanged',
  DUPLICATE_CONFIRM_NEEDED: 'errConfirmNeeded',
  DUPLICATE_UNDO_CLOSED: 'errUndoClosed',
  DUPLICATE_NOT_REMOVED: 'errNotRemoved',
  VALIDATION_ERROR: 'errGeneric',
};

/** The server said no: asking again gives the same answer. Any other failure may pass. */
export function isRefused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/** What the server asks to confirm before an answer; null for any other failure. */
export function confirmNeeded(error: unknown): DuplicateConfirmNeeded | null {
  if (!(error instanceof ApiError) || error.code !== 'DUPLICATE_CONFIRM_NEEDED' || !error.details) return null;
  // Typed by `DuplicateAnswerRefusalResponse`, the declared 409 body of an answer.
  return error.details as DuplicateConfirmNeeded;
}

export function duplicatesErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const key = CODE_TO_KEY[error.code];
    if (key) return t('duplicates', key);
    if (error.status === 403) return t('duplicates', 'errForbidden');
  }
  return t('duplicates', 'errGeneric');
}
