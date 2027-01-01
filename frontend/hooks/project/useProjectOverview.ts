import {queryOptions, useQuery} from '@tanstack/react-query';

import {isRefused} from '@/lib/duplicates/errors';
import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchProjectOverview, type ProjectOverviewRead} from '@/services/projectOverviewService';

/** While duplicates are looked for the next step is not known yet: the page reads itself again. */
const CHECKING_POLL_MS = 3000;

/** The one Overview read, which every member may ask for; it polls while a duplicate check is on its way. */
export function projectOverviewQueryOptions(projectId: string) {
  return queryOptions<ProjectOverviewRead, Error>({
    queryKey: screeningKeys.overview(projectId),
    enabled: Boolean(projectId),
    refetchInterval: ({state: {data, error}}) =>
      data?.references.checking_duplicates && !isRefused(error) ? CHECKING_POLL_MS : false,
    queryFn: async () => {
      const result = await fetchProjectOverview(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/**
 * The Overview projection. Always refetched on mount: extraction publication and a PDF
 * attachment never invalidate screening keys, and a co-reviewer's decision never reaches this cache.
 */
export function useProjectOverview(projectId: string) {
  return useQuery({...projectOverviewQueryOptions(projectId), refetchOnMount: 'always'});
}
