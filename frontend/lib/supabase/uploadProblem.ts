import {t} from '@/lib/copy';

/**
 * A refused storage upload as a sentence for the person. The storage service
 * answers with the database's own words ("new row violates row-level security
 * policy"): they stay in `cause`, for the log, and are never shown.
 */
export function uploadProblem(error: {message: string; statusCode?: string}): Error {
  const key = error.statusCode === '403' ? 'errors_uploadNotAllowed' : 'errors_uploadFailed';
  return new Error(t('common', key), {cause: error});
}
