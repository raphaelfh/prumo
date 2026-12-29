/**
 * The project's duplicate check: `useDuplicateCheck` watches the light status read and
 * refetches the screening family when a check ends, because it removes records by rule.
 * The count on the Duplicates tab shares that read.
 */
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import type {ApiError} from '@/integrations/api/client';
import {checkDue, checkEnded, checkOnItsWay} from '@/lib/duplicates/check';
import {isRefused} from '@/lib/duplicates/errors';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {
  fetchDuplicateStatus,
  postDuplicateCheck,
  type DuplicateCheckRead,
  type DuplicateStatusRead,
} from '@/services/duplicateGroupsService';

export const CHECK_POLL_MS = 3000;
/** The wait after none, one, two... failed polls in a row; past the last, polling stops. */
const POLL_DELAYS_MS = [CHECK_POLL_MS, 6000, 12_000, 24_000, 30_000];

/** The one status read. */
function duplicateStatusQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: screeningKeys.duplicateStatus(projectId),
    queryFn: async (): Promise<DuplicateStatusRead> => {
      const result = await fetchDuplicateStatus(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // The poll of `useDuplicateCheck` is its own retry, and all share one query.
    retry: false,
  });
}

/** How many groups wait, for the Duplicates tab: 0 until read. It never polls. */
export function useDuplicateGroupCount(projectId: string, enabled: boolean): number {
  const {data} = useQuery({...duplicateStatusQueryOptions(projectId), enabled: enabled && Boolean(projectId)});
  return data?.groups ?? 0;
}

/** What the Duplicates view needs of the request for a check. */
export interface DuplicateCheckRequest {
  requesting: boolean;
  /** The last request was refused, so the check it asked for never began. */
  requestFailed: boolean;
  request: (options?: {onError?: (error: ApiError) => void}) => void;
  /** It cannot be read: refused, failed at the first read, or five times in a row. */
  stopped: boolean;
  /** Read the check again and go back to polling. */
  retry: () => void;
}

export interface DuplicateCheck extends DuplicateCheckRequest {
  status: DuplicateStatusRead | undefined;
  /** `status` was read since the page opened, not kept from before. */
  isFresh: boolean;
}

/**
 * Mounted once, by the Screening tab, for a manager: asks for a check when none ran on
 * today's rules, polls the status read while one is on its way, and refetches the
 * screening family when it ends.
 */
export function useDuplicateCheck(projectId: string, enabled: boolean): DuplicateCheck {
  const queryClient = useQueryClient();
  // The query's error count at its last success: the errors since are failures in a row.
  const [counted, setCounted] = useState({projectId, errors: 0});
  const errorsBefore = counted.projectId === projectId ? counted.errors : 0;
  const query = useQuery({
    ...duplicateStatusQueryOptions(projectId),
    enabled: enabled && Boolean(projectId),
    // Not `refetchOnMount`: the tab mounts before it knows the caller is a manager, and a
    // query enabled later reads again only when its cached data is stale.
    staleTime: 0,
    refetchInterval: ({state}) => {
      if (!state.data || !checkOnItsWay(state.data.check) || isRefused(state.error)) return false;
      const failures = state.status === 'error' ? state.errorUpdateCount - errorsBefore : 0;
      return POLL_DELAYS_MS[failures] ?? false;
    },
  });
  if (query.isSuccess && (counted.projectId !== projectId || counted.errors !== query.errorUpdateCount)) {
    setCounted({projectId, errors: query.errorUpdateCount});
  }
  const check = query.data?.check;
  // Nothing reads it again by itself: refused, never read, or five failures in a row.
  const stopped =
    query.isError &&
    (isRefused(query.error) || !query.data || query.errorUpdateCount - errorsBefore >= POLL_DELAYS_MS.length);

  const {mutate, isPending, isError, variables} = useMutation<DuplicateCheckRead, ApiError, string>({
    mutationFn: async (id) => {
      const result = await postDuplicateCheck(id);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // The answer goes in the cache first: a check that ends before the refetch still reads as ended.
    onSuccess: (answer, id) =>
      queryClient.setQueryData(screeningKeys.duplicateStatus(id), (read: DuplicateStatusRead | undefined) =>
        read ? {...read, check: answer} : read,
      ),
    onSettled: (_answer, _error, id) => invalidateScreening(queryClient, id),
  });

  // Only a read made since the mount says so: a cached one may predate the check it lacks.
  const due = enabled && query.isSuccess && query.isFetchedAfterMount && checkDue(query.data.check);
  const askedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!due || askedFor.current === projectId) return;
    askedFor.current = projectId;
    mutate(projectId);
  }, [due, projectId, mutate]);

  const seen = useRef<{projectId: string; check: DuplicateCheckRead} | null>(null);
  useEffect(() => {
    if (!enabled || !check) return;
    const before = seen.current;
    seen.current = {projectId, check};
    if (before?.projectId === projectId && checkEnded(before.check, check)) {
      void invalidateScreening(queryClient, projectId);
    }
  }, [enabled, check, projectId, queryClient]);

  const mine = variables === projectId;
  return {
    status: query.data,
    isFresh: query.isSuccess && query.isFetchedAfterMount,
    requesting: isPending && mine,
    requestFailed: isError && mine,
    request: (options) => mutate(projectId, {onError: options?.onError}),
    stopped,
    retry: () => {
      setCounted({projectId, errors: query.errorUpdateCount});
      void query.refetch();
    },
  };
}
