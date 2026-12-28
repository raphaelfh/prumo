/**
 * PubMed's count of the query on offer in Sources. Asked once per version, without a press, and kept
 * while the page lives: a return or a window focus asks nothing again, also after a failure.
 */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import {checkPubmedQuery, type PubmedCheckRead} from '@/services/searchService';

interface SourceCheck {
  /** Only ever about the text on offer. */
  result: PubmedCheckRead | undefined;
  checking: boolean;
  error: Error | null;
  checkAgain(): void;
}

export function useSourceCheck(projectId: string, offer: QueryOnOffer | null, enabled: boolean): SourceCheck {
  const query = offer?.query ?? '';
  const {data, isFetching, error, refetch} = useQuery({
    // The text is no part of the key: a key is seen outside the page.
    queryKey: screeningKeys.sourceCheck(projectId, offer?.from, offer?.version, offer?.savedAt),
    queryFn: async () => {
      const answer = await checkPubmedQuery(projectId, query);
      if (!answer.ok) throw answer.error;
      return {asked: query, result: answer.data};
    },
    // One that failed waits for *Check again*.
    enabled: ({state}) => enabled && offer !== null && state.status !== 'error',
    staleTime: Infinity,
    gcTime: Infinity,
    // Offline too it is tried, and ends as a lost answer instead of waiting unsaid.
    networkMode: 'always',
    retry: false,
  });
  return {
    result: data && data.asked === offer?.query ? data.result : undefined,
    checking: isFetching,
    error,
    checkAgain: () => void refetch(),
  };
}
