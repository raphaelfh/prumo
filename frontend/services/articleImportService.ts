/**
 * Reference import service. RIS files are read and parsed in the browser and written
 * by the API (`POST /api/v1/projects/{id}/articles/import/ris`); the server
 * dedupes, chunks and reports per row. The route needs a reviewer-capable
 * role: a viewer's attempt comes back as an ApiError 403, a non-member's as 404.
 *
 * NOTE: toast and message presentation belong to the caller.
 */
import {ApiError, apiClient} from '@/integrations/api/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {t} from '@/lib/copy';
import {decodeRisFile, parseRisFile, type ParsedRisFile, type RisEncoding} from '@/lib/risParser';

export type RisArticleRecord = components['schemas']['RisArticleRecord'];
export type RisImportResult = components['schemas']['RisImportResult'];
export type RisImportFailure = components['schemas']['RisImportFailure'];
type RisImportRequest = components['schemas']['RisImportRequest'];

export interface RisFile extends ParsedRisFile {
  name: string;
  encoding: RisEncoding;
}

export function readRisFile(file: File): Promise<ErrorResult<RisFile>> {
  return toResult(async () => {
    const bytes = await file.arrayBuffer().catch(() => {
      throw new Error(t('articles', 'risFileReadFailed'));
    });
    const {text, encoding} = decodeRisFile(bytes);
    return {name: file.name, encoding, ...parseRisFile(text)};
  }, 'articleImportService.readRisFile');
}

export function importRisRecords(
  projectId: string,
  records: RisArticleRecord[],
): Promise<ErrorResult<RisImportResult>> {
  const body: RisImportRequest = {records};
  return toResult(
    () => apiClient<RisImportResult>(`/api/v1/projects/${projectId}/articles/import/ris`, {method: 'POST', body}),
    'articleImportService.importRisRecords',
  );
}

/**
 * The rows a refused import names: a file with no importable record answers 422
 * with the per-row failures in `error.details.failed`. Any other error names none.
 */
export function rejectedRows(error: Error): RisImportFailure[] {
  if (!(error instanceof ApiError)) return [];
  const failed = error.details?.failed;
  return Array.isArray(failed) ? (failed as RisImportFailure[]) : [];
}
