/** What the server says of an export that it prepares in the background, for both kinds of export. */
import {ApiError} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {getExportStatus as getArticlesExportStatus, type ExportStatusResponse} from '@/services/articlesExportService';
import {getExportStatus as getExtractionExportStatus} from '@/services/extractionExportService';
import type {ArticlesExportJob, ExtractionExportJob} from '@/types/background-jobs';

export type ExportJob = ArticlesExportJob | ExtractionExportJob;

const isApiError = (error: Error, code: string): boolean => error instanceof ApiError && error.code === code;

/** The server keeps an export for an hour and then forgets it. */
export const isExportGone = (error: Error): boolean => isApiError(error, 'NOT_FOUND');

/** Another read gives no other answer. Every other failure, such as a lost connection, may pass. */
export const isExportReadFinal = (error: Error): boolean => isExportGone(error) || isApiError(error, 'FORBIDDEN');

export function readExportJob(job: ExportJob): Promise<ErrorResult<ExportStatusResponse>> {
  return toResult(
    () =>
      job.type === 'articles-export'
        ? getArticlesExportStatus(job.metadata.backendJobId)
        : getExtractionExportStatus(job.metadata.projectId, job.metadata.backendJobId),
    'exportJobService.readExportJob',
    isExportGone,
  );
}

/** A link to the file that works now; `expired` when there is none any more. */
export async function readExportLink(job: ExportJob): Promise<ErrorResult<{url: string} | 'expired'>> {
  const read = await readExportJob(job);
  if (!read.ok) return isExportGone(read.error) ? {ok: true, data: 'expired'} : read;
  const {download_url: url, expires_at: until} = read.data;
  const usable = url && (!until || Date.parse(until) > Date.now());
  return {ok: true, data: usable ? {url} : 'expired'};
}
