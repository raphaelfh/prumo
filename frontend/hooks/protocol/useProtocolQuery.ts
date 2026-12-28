import {hashKey, queryOptions, useQuery, type UseQueryResult} from '@tanstack/react-query';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {ApiError} from '@/integrations/api/client';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchProtocolQuery, type ProtocolQueryRead} from '@/services/strategyService';

async function readProtocolQuery(projectId: string): Promise<ProtocolQueryRead> {
  const result = await fetchProtocolQuery(projectId);
  if (!result.ok) throw result.error;
  return result.data;
}

/** The previous API has no such route. */
const isMissing = (error: Error) => error instanceof ApiError && error.status === 404;
const retry = (failures: number, error: Error) => !isMissing(error) && failures < 1;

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
    queryFn: () => readProtocolQuery(projectId),
    enabled,
    placeholderData: (last, asked) =>
      asked && hashKey(asked.queryKey.slice(0, -1)) === hashKey(keyOf(null).slice(0, -1)) ? last : undefined,
    // Somebody else's save can change what it says and neither number.
    staleTime: 0,
    retry,
  });
}

/** What Sources knows of the protocol's query and databases. */
export interface SourcesRead {
  /** The last answer: a read that fails later keeps it. */
  read: ProtocolQueryRead | null;
  /** It answered at least once, a missing route included; never false again. */
  answered: boolean;
  /** The API has no such route: no error. */
  missing: boolean;
  /** Why the last read failed. */
  error: Error | null;
  reload(): Promise<unknown>;
}

/** Sources has no protocol on its page, so its key holds no version. A missing route is the answer `null`. */
export const sourcesQueryOptions = (projectId: string) =>
  queryOptions<ProtocolQueryRead | null, Error>({
    queryKey: protocolKeys.sourcesQuery(projectId),
    queryFn: () =>
      readProtocolQuery(projectId).catch((error: Error) => {
        if (isMissing(error)) return null;
        throw error;
      }),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    retry,
  });

export function useSourcesQuery(projectId: string, enabled: boolean): SourcesRead {
  const {data, error, refetch} = useQuery({...sourcesQueryOptions(projectId), enabled});
  return {
    read: data ?? null,
    answered: data !== undefined,
    missing: data === null,
    error,
    reload: () => refetch(),
  };
}
