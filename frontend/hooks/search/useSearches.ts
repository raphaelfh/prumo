/**
 * The project's searches. The key sits under `screeningKeys.project`, so every
 * import, correction and withdrawal that refreshes screening refreshes the list.
 */
import {queryOptions, useQuery, useQueryClient} from '@tanstack/react-query';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {fetchSearches, logSearch, type SearchListRead, type SearchLog} from '@/services/searchService';

const SEARCHES_POLL_MS = 3000;

export const searchesQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: screeningKeys.searches(projectId),
    queryFn: async (): Promise<SearchListRead> => {
      const result = await fetchSearches(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // Writes made elsewhere (a co-reviewer's import) never reach this cache.
    refetchOnMount: 'always',
    // `useFreshSources` asks then, together with the protocol's query.
    refetchOnWindowFocus: false,
    refetchInterval: ({state: {data}}) =>
      data?.searches.some(({import_run: run}) => run?.status === 'pending' || run?.status === 'running')
        ? SEARCHES_POLL_MS
        : false,
  });

export const useSearches = (projectId: string) => useQuery(searchesQueryOptions(projectId));

/** Logs a search made elsewhere. Pending until the list is read again, so a second press cannot log it twice. */
export function useLogSearch(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: async (body: SearchLog) => {
      const result = await logSearch(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateScreening(queryClient, projectId),
  });
}
