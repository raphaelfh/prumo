/**
 * Related publications. The read sits under `screeningKeys.project`, so the existing
 * `invalidateScreening` refreshes it too.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchStudies, type StudiesRead} from '@/services/studiesService';

export function useStudies(projectId: string) {
  return useQuery<StudiesRead, Error>({
    queryKey: screeningKeys.studies(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchStudies(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
