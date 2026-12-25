/**
 * The project's searches. The key sits under `screeningKeys.project`, so every
 * import, correction and withdrawal that refreshes screening refreshes the list.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchSearches, type SearchListRead} from '@/services/searchService';

const SEARCHES_POLL_MS = 3000;

export function useSearches(projectId: string) {
  return useQuery({
    queryKey: screeningKeys.searches(projectId),
    queryFn: async (): Promise<SearchListRead> => {
      const result = await fetchSearches(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // Writes made elsewhere (a co-reviewer's import) never reach this cache.
    refetchOnMount: 'always',
    refetchInterval: ({state: {data}}) =>
      data?.searches.some(({import_run: run}) => run?.status === 'pending' || run?.status === 'running')
        ? SEARCHES_POLL_MS
        : false,
  });
}
