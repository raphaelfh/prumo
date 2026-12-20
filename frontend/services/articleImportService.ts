/**
 * Reference import service. RIS records are parsed in the browser and written
 * by the API (`POST /api/v1/projects/{id}/articles/import/ris`); the server
 * dedupes, chunks and reports per row. The route needs a reviewer-capable
 * role: a viewer's attempt comes back as an ApiError 403, a non-member's as 404.
 *
 * NOTE: toast and message presentation belong to the caller.
 */
import {apiClient} from '@/integrations/api/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/lib/error-utils';

export type RisArticleRecord = components['schemas']['RisArticleRecord'];
export type RisImportResult = components['schemas']['RisImportResult'];
type RisImportRequest = components['schemas']['RisImportRequest'];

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
