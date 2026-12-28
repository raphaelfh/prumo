/** Reporting reads and downloads: the methods facts, the search report, and the manager-only audit log with its export. */
import {apiBlobClient, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type AuditPageRead = components['schemas']['AuditPageRead'];
export type AuditEntryRead = components['schemas']['AuditEntryRead'];
export type MethodsFactsRead = components['schemas']['MethodsFactsRead'];
export type SearchReportRead = components['schemas']['SearchReportRead'];
export type AuditExportFormat = 'csv' | 'json';

/** One page of the audit log, newest first. 403 for a member who is not a manager. */
export function fetchAuditPage(projectId: string, limit: number, offset: number): Promise<ErrorResult<AuditPageRead>> {
  return toResult(
    () => apiClient<AuditPageRead>(`/api/v1/projects/${projectId}/audit?limit=${limit}&offset=${offset}`),
    'reportingService.fetchAuditPage',
  );
}

/** The whole audit log as a file. 422 `AUDIT_EXPORT_TOO_LARGE` over the row cap, never a short file. */
export function exportAudit(
  projectId: string,
  format: AuditExportFormat,
): Promise<ErrorResult<{blob: Blob; filename: string}>> {
  return toResult(async () => {
    const result = await apiBlobClient(
      `/api/v1/projects/${projectId}/audit/export?format=${format}`,
      {method: 'GET'},
      `audit-${projectId}.${format}`,
    );
    if (result.kind !== 'sync') throw new Error('Unexpected export response');
    return {blob: result.blob, filename: result.filename};
  }, 'reportingService.exportAudit');
}

/** The stored facts the Methods text is built from; its `counts` are the PRISMA counts. 403 for a non-member. */
export function fetchMethodsFacts(projectId: string): Promise<ErrorResult<MethodsFactsRead>> {
  return toResult(
    () => apiClient<MethodsFactsRead>(`/api/v1/projects/${projectId}/reporting/methods`),
    'reportingService.fetchMethodsFacts',
  );
}

/** What was searched, where, when and how; its `identified` are the PRISMA counts. 403 for a non-member. */
export function fetchSearchReport(projectId: string): Promise<ErrorResult<SearchReportRead>> {
  return toResult(
    () => apiClient<SearchReportRead>(`/api/v1/projects/${projectId}/reporting/search`),
    'reportingService.fetchSearchReport',
  );
}
