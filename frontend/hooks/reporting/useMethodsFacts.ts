/** The stored facts behind the Methods text. Keyed under `screeningKeys.project`, so a screening write refreshes it. */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchMethodsFacts, type MethodsFactsRead} from '@/services/reportingService';

export function useMethodsFacts(projectId: string) {
  return useQuery({
    queryKey: screeningKeys.methods(projectId),
    enabled: Boolean(projectId),
    // An import or a decision made elsewhere never reaches this cache.
    refetchOnMount: 'always',
    // Read again with the protocol when the tab comes back: the Methods text compares the two.
    refetchOnWindowFocus: 'always',
    queryFn: async (): Promise<MethodsFactsRead> => {
      const result = await fetchMethodsFacts(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
