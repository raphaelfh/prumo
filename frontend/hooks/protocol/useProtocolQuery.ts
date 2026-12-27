import {useQuery, type UseQueryResult} from '@tanstack/react-query';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {ApiError} from '@/integrations/api/client';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchProtocolQuery, type ProtocolQueryRead} from '@/services/strategyService';

/**
 * The query the protocol holds, for the protocol on the page and this version of the strategy: a change
 * of either reads it again, and until then there is none.
 */
export function useProtocolQuery(
  doc: ProtocolDocumentApi,
  strategyVersion: number | null,
  enabled: boolean,
): UseQueryResult<ProtocolQueryRead, Error> {
  const {projectId, ledger} = doc;
  return useQuery<ProtocolQueryRead, Error>({
    queryKey: protocolKeys.searchQuery(projectId, ledger.read.base_version, strategyVersion),
    queryFn: async () => {
      const result = await fetchProtocolQuery(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled,
    // Somebody else's save can change what it says and neither number.
    staleTime: 0,
    // The previous API has no such route.
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });
}
