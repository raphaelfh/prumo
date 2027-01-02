import {t} from '@/lib/copy';
import {isNoConnection, normalizeError} from '@/lib/error-utils';

/**
 * A refused storage upload as a sentence for the person. The storage service
 * answers with the database's own words ("new row violates row-level security
 * policy"): they stay in `cause`, for the log, and are never shown.
 */
export function uploadProblem(error: {message: string; statusCode?: string}): Error {
  if (isNoConnection(error)) return normalizeError(error);
  const key = error.statusCode === '403' ? 'errors_uploadNotAllowed' : 'errors_uploadFailed';
  return new Error(t('common', key), {cause: error});
}
