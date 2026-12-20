import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchProjectOverview, type ProjectOverviewRead} from '@/services/projectOverviewService';

/**
 * The Overview projection. Always refetched on mount: extraction publication and a PDF
 * attachment never invalidate screening keys, and a co-reviewer's decision never reaches this cache.
 */
export function useProjectOverview(projectId: string) {
  return useQuery<ProjectOverviewRead, Error>({
    queryKey: screeningKeys.overview(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchProjectOverview(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
