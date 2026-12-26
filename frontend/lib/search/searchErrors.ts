/** What a refused or unanswered search request says to the person. */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

/** A 5xx with one of these is the server's answer: it knows nothing was saved. */
const ANSWERED = ['EXTERNAL_SERVICE_ERROR', 'SERVICE_UNAVAILABLE', 'NCBI_EMAIL_NOT_CONFIGURED'];

/** No answer came back, so the write may or may not have happened. */
export function isAnswerLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0 || error.status === 408) return true;
  return error.status >= 500 && !ANSWERED.includes(error.code);
}

export function searchErrorMessage(error: unknown): string {
  if (isAnswerLost(error)) return t('search', 'errLost');
  if (!(error instanceof ApiError)) return t('search', 'errGeneric');
  // By status: a route's own limit answers without the envelope, so without a code.
  if (error.status === 429) return t('search', 'errTryLater');
  switch (error.code) {
    case 'NCBI_EMAIL_NOT_CONFIGURED':
    case 'SERVICE_UNAVAILABLE':
      return t('search', 'errUnavailable');
    case 'EXTERNAL_SERVICE_ERROR':
      return t('search', 'errPubmed');
    case 'STRATEGY_CHANGED':
      return t('strategy', 'changedBeforeRun');
    case 'SEARCH_TOO_LARGE': {
      const {count, limit} = error.details ?? {};
      return `${tooLargeMessage(Number(count), Number(limit))} ${t('search', 'tooManySplit')}`;
    }
  }
  // A conflict says what is happening to the search.
  return error.status === 409 ? error.message : t('search', 'errGeneric');
}

/** A check saves nothing: an unanswered one is only not checked. */
export function checkFailureMessage(error: unknown, otherwise = searchErrorMessage): string {
  const unanswered = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return unanswered ? t('strategy', 'notChecked') : otherwise(error);
}

export function tooLargeMessage(count: number, limit: number): string {
  return fill(t('search', 'tooMany'), {count: count.toLocaleString('en-US'), limit: limit.toLocaleString('en-US')});
}

/** A refused correction or withdrawal says why in the server's own words. */
export function changeErrorMessage(error: unknown): string {
  const refused = error instanceof ApiError && [403, 404, 422].includes(error.status);
  return refused ? error.message : searchErrorMessage(error);
}
