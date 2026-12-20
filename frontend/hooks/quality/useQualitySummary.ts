/** The Quality Summary read. Keyed under `screeningKeys.project`, so a screening write refreshes it. */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import type {ListScope} from '@/lib/scope';
import {fetchQualitySummary, type QualitySummaryRead} from '@/services/qualitySummaryService';

export function useQualitySummary(projectId: string, scope: ListScope, templateId: string | null) {
  return useQuery({
    queryKey: screeningKeys.qualitySummary(projectId, scope, templateId),
    enabled: Boolean(projectId),
    // A finalized run or a screening decision made elsewhere never reaches this cache.
    refetchOnMount: 'always',
    queryFn: async (): Promise<QualitySummaryRead> => {
      const result = await fetchQualitySummary(projectId, scope, templateId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
