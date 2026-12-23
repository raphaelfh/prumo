import {useInfiniteQuery, useQuery, type UseInfiniteQueryResult, type UseQueryResult, type InfiniteData} from '@tanstack/react-query';

import {protocolKeys} from '@/lib/query-keys/protocol';
import {
  fetchProtocolVersion,
  listProtocolVersions,
  type ProtocolVersionDetail,
  type ProtocolVersionPage,
} from '@/services/protocolService';

/** The history, newest first, a page at a time: `next_before` is the cursor of the next older page. */
export function useProtocolVersions(
  projectId: string,
  enabled: boolean,
): UseInfiniteQueryResult<InfiniteData<ProtocolVersionPage, number | undefined>, Error> {
  return useInfiniteQuery({
    queryKey: protocolKeys.versions(projectId),
    queryFn: async ({pageParam}) => {
      const result = await listProtocolVersions(projectId, pageParam);
      if (!result.ok) throw result.error;
      return result.data;
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.next_before ?? undefined,
    enabled,
    // A save elsewhere adds a version, and an agent may write while the dialog is open.
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** One version: its text as it stood and what it changed. A version never changes once cut. */
export function useProtocolVersion(projectId: string, number: number | null): UseQueryResult<ProtocolVersionDetail, Error> {
  return useQuery<ProtocolVersionDetail, Error>({
    queryKey: protocolKeys.version(projectId, number ?? 0),
    queryFn: async () => {
      const result = await fetchProtocolVersion(projectId, number as number);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: number !== null,
    staleTime: Infinity,
  });
}
