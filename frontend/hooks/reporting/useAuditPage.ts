/** One page of the manager's audit log; the previous page stays on screen while the next loads. */
import {keepPreviousData, useMutation, useQuery} from '@tanstack/react-query';

import {reportingKeys} from '@/lib/query-keys/reporting';
import {exportAudit, fetchAuditPage, type AuditExportFormat, type AuditPageRead} from '@/services/reportingService';

export const AUDIT_PAGE_SIZE = 50;

export function useAuditPage(projectId: string, page: number) {
  return useQuery({
    queryKey: reportingKeys.audit(projectId, page),
    enabled: Boolean(projectId),
    placeholderData: keepPreviousData,
    // An agent action or an AI pass recorded elsewhere never reaches this cache.
    refetchOnMount: 'always',
    queryFn: async (): Promise<AuditPageRead> => {
      const result = await fetchAuditPage(projectId, AUDIT_PAGE_SIZE, page * AUDIT_PAGE_SIZE);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useAuditExport(projectId: string) {
  return useMutation({
    mutationFn: async (format: AuditExportFormat) => {
      const result = await exportAudit(projectId, format);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
