/** What a refused or unanswered search request says to the person. */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

/** The strategy is no longer the version the request was about, whoever saved the newer one. */
export const isStrategyChanged = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'STRATEGY_CHANGED';

/** A 5xx with one of these is the server's answer: it knows nothing was saved. */
const ANSWERED = ['EXTERNAL_SERVICE_ERROR', 'SERVICE_UNAVAILABLE', 'NCBI_EMAIL_NOT_CONFIGURED'];

/** No answer came back, so the write may or may not have happened. */
export function isAnswerLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0 || error.status === 408) return true;
  return error.status >= 500 && !ANSWERED.includes(error.code);
}

/** `split`: what to do about a search above the limit. */
export function searchErrorMessage(error: unknown, split = t('search', 'tooManySplit')): string {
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
      return `${tooLargeMessage(Number(count), Number(limit))} ${split}`;
    }
  }
  // A conflict says what is happening to the search.
  return error.status === 409 ? error.message : t('search', 'errGeneric');
}

/** A run refused to this person, or for a project not found, says why in the server's own words. */
export function runErrorMessage(error: unknown, split: string): string {
  const refused = error instanceof ApiError && [403, 404].includes(error.status);
  return refused ? error.message : searchErrorMessage(error, split);
}

/** A check saves nothing: an unanswered one is only not checked. */
export function checkFailureMessage(error: unknown, otherwise = searchErrorMessage): string {
  const unanswered = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return unanswered ? t('strategy', 'notChecked') : otherwise(error);
}

export function tooLargeMessage(count: number, limit: number): string {
  return fill(t('search', 'tooMany'), {count: count.toLocaleString('en-US'), limit: limit.toLocaleString('en-US')});
}

const isUnavailable = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'SERVICE_UNAVAILABLE';

/** Why the strategy could not be read. */
export function strategyReadMessage(error: unknown): string {
  // The server says there that a newer prumo saved it, and what to do.
  return isUnavailable(error) ? error.message : t('search', 'loadErrorMessage');
}

/** Why the strategy was not saved. */
export function strategySaveMessage(error: unknown): string {
  if (isAnswerLost(error)) return t('strategy', 'leftNoAnswer');
  if (isUnavailable(error)) return error.message;
  // By status: its code speaks of a run.
  if (error instanceof ApiError && error.status === 409) return t('strategy', 'leftConflict');
  return changeErrorMessage(error);
}

/** A refused correction or withdrawal says why in the server's own words. */
export function changeErrorMessage(error: unknown): string {
  const refused = error instanceof ApiError && [403, 404, 422].includes(error.status);
  return refused ? error.message : searchErrorMessage(error);
}
