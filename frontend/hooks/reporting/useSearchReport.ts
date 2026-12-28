/** What was searched, for the report. Keyed under `screeningKeys.project`, so a change of a search reads it again. */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchSearchReport, type SearchReportRead} from '@/services/reportingService';

export function useSearchReport(projectId: string) {
  return useQuery({
    queryKey: screeningKeys.searchReport(projectId),
    enabled: Boolean(projectId),
    // A save to the protocol, or a change made elsewhere, never reaches this cache.
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: async (): Promise<SearchReportRead> => {
      const result = await fetchSearchReport(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
