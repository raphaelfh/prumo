import {hashKey, useQuery, type UseQueryResult} from '@tanstack/react-query';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {ApiError} from '@/integrations/api/client';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchProtocolQuery, type ProtocolQueryRead} from '@/services/strategyService';

/**
 * The query the protocol holds, for the protocol on the page and this version of the strategy: a change
 * of either reads it again. After another version of the strategy alone the last answer stays meanwhile, as
 * `isPlaceholderData`: the line that compares goes on, and nothing is saved on it.
 */
export function useProtocolQuery(
  doc: ProtocolDocumentApi,
  strategyVersion: number | null,
  enabled: boolean,
): UseQueryResult<ProtocolQueryRead, Error> {
  const {projectId, ledger} = doc;
  const keyOf = (version: number | null) => protocolKeys.searchQuery(projectId, ledger.read.base_version, version);
  return useQuery<ProtocolQueryRead, Error>({
    queryKey: keyOf(strategyVersion),
    queryFn: async () => {
      const result = await fetchProtocolQuery(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled,
    placeholderData: (last, asked) =>
      asked && hashKey(asked.queryKey.slice(0, -1)) === hashKey(keyOf(null).slice(0, -1)) ? last : undefined,
    // Somebody else's save can change what it says and neither number.
    staleTime: 0,
    // The previous API has no such route.
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });
}
