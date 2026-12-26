/**
 * PubMed import service: the dry run, the start and the run read. Same contract
 * as `screeningService`: `ErrorResult<T>`, never a throw, never a toast.
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ImportSearch} from '@/lib/search/sources';
import type {components} from '@/types/api/schema';

export type PubmedDryRunRead = components['schemas']['PubmedDryRunRead'];
export type PubmedImportStarted = components['schemas']['PubmedImportStarted'];
export type ImportRunRead = components['schemas']['ImportRunRead'];

/** Counts only, nothing written. 422 VALIDATION_ERROR when the server refuses the list. */
export function dryRunPubmedImport(
  projectId: string,
  pmids: string[],
): Promise<ErrorResult<PubmedDryRunRead>> {
  return toResult(
    () =>
      apiClient<PubmedDryRunRead>(`/api/v1/projects/${projectId}/imports/pubmed`, {
        method: 'POST',
        body: {pmids, dry_run: true},
      }),
    'pubmedImportService.dryRunPubmedImport',
  );
}

/** 202 with the run to poll; 503 NCBI_EMAIL_NOT_CONFIGURED / SERVICE_UNAVAILABLE when it cannot start. */
export function startPubmedImport(
  projectId: string,
  pmids: string[],
  search: ImportSearch | null,
): Promise<ErrorResult<PubmedImportStarted>> {
  return toResult(
    () =>
      apiClient<PubmedImportStarted>(`/api/v1/projects/${projectId}/imports/pubmed`, {
        method: 'POST',
        body: {pmids, dry_run: false, ...(search && {search})},
      }),
    'pubmedImportService.startPubmedImport',
  );
}

/** 404 when the run is missing, in another project, or another requester's. */
export function fetchImportRun(projectId: string, syncRunId: string): Promise<ErrorResult<ImportRunRead>> {
  return toResult(
    () => apiClient<ImportRunRead>(`/api/v1/projects/${projectId}/imports/${syncRunId}`),
    'pubmedImportService.fetchImportRun',
  );
}
