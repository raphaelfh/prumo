/**
 * Every project article in one screening phase, as the caller may see it: the
 * lists and the queue. Status and outcome are server-computed (and blind-safe), so
 * a decision refetches this read rather than patching it.
 */
import {queryOptions, useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchScreeningRecords, type ScreeningPhase, type ScreeningRecordsRead} from '@/services/screeningService';

/** The one records read of a phase: the lists and the header's counts share it. */
export function screeningRecordsQueryOptions(projectId: string, phase: ScreeningPhase) {
  return queryOptions({
    queryKey: screeningKeys.records(projectId, phase),
    queryFn: async (): Promise<ScreeningRecordsRead> => {
      const result = await fetchScreeningRecords(projectId, phase);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useScreeningRecords(projectId: string, phase: ScreeningPhase, enabled: boolean) {
  return useQuery({
    ...screeningRecordsQueryOptions(projectId, phase),
    enabled: enabled && Boolean(projectId),
    // Writes made elsewhere (a co-reviewer's decision, another session's
    // import) never reach this cache: under the app's 5-minute staleTime a remount would
    // otherwise keep a deleted article or miss a newly imported one.
    refetchOnMount: 'always',
  });
}
