/**
 * The waiting groups of copies, one on screen, and the removed records.
 *
 * The group on screen is held by its kept record's id, never by its place, because a
 * refetch reorders: when it leaves the page it is looked up by that id. An answer, Undo
 * and Restore refetch the screening family.
 *
 * Articles a person selected are a group too (`useChosenGroup`): one, which waits for nobody.
 */
import {useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData} from '@tanstack/react-query';
import {useState} from 'react';

import type {ApiError} from '@/integrations/api/client';
import type {ErrorResult} from '@/lib/error-utils';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {
  fetchDuplicateGroups,
  fetchDuplicateRemoved,
  fetchRemovedDuplicateIds,
  GROUPS_PAGE,
  postDuplicateAnswer,
  postDuplicateRestore,
  postDuplicateUndo,
  type DuplicateAnswerCreate,
  type DuplicateAnswerResult,
  type DuplicateGroupRead,
  type DuplicateGroupsRead,
  type DuplicateGroupsRequest,
  type DuplicateRemovedRead,
  type DuplicateRestoreResult,
  type DuplicateUndoResult,
} from '@/services/duplicateGroupsService';

async function unwrap<T>(read: Promise<ErrorResult<T>>): Promise<T> {
  const result = await read;
  if (!result.ok) throw result.error;
  return result.data;
}

/** Which page is read, and which of its groups is on screen. */
interface Where {
  /** The record the screen was opened at. */
  asked: string | null;
  request: DuplicateGroupsRequest;
  /** The kept record of the group on screen. */
  held: string | null;
  /** With nothing held: the place among all groups of the one to show. */
  at: number | null;
}

const start = (asked: string | null): Where => ({
  asked,
  request: asked ? {article: asked} : {offset: 0},
  held: null,
  at: null,
});

const keptOf = (group: DuplicateGroupRead) => group.copies[0].article_id;

/**
 * The group of `page` to show, and where that leaves the screen. No group: another page
 * has to be read, or a read on its way has to end. Returns `where` itself when nothing moves.
 */
function settle(where: Where, page: DuplicateGroupsRead, fetching: boolean): {where: Where; index: number | null} {
  const {held, at, request} = where;
  const {groups, offset, total} = page;
  const wait = {where, index: null};
  const read = (next: DuplicateGroupsRequest, keep: Partial<Where>) =>
    JSON.stringify(next) === JSON.stringify(request) ? wait : {where: {...where, ...keep, request: next}, index: null};
  const hold = (index: number) => {
    const kept = keptOf(groups[index]);
    return {where: where.held === kept && at === null ? where : {...where, held: kept, at: null}, index};
  };

  if (held) {
    let index = groups.findIndex((group) => keptOf(group) === held);
    if (index < 0) index = groups.findIndex((group) => group.copies.some((copy) => copy.article_id === held));
    if (index >= 0) return hold(index);
    if (fetching) return wait;
    // Not asked for by its id yet; if it was, the group is gone and the first one shows.
    if (!('article' in request && request.article === held)) return read({article: held}, {at: null});
  }
  const index = !held && at !== null ? at - offset : 0;
  if (index < 0) return read({offset: at ?? 0}, {});
  if (index >= groups.length) {
    if (fetching) return wait;
    if (offset + groups.length < total) return read({offset: offset + groups.length}, {held: null});
    if (groups.length === 0) return offset > 0 ? read({offset: 0}, {held: null, at: null}) : wait;
  }
  return hold(Math.min(index, groups.length - 1));
}

/** The page once the answered group is replaced by what is left of it. */
function answered(page: DuplicateGroupsRead, keptId: string, remaining: DuplicateGroupRead[]) {
  const index = page.groups.findIndex((group) => keptOf(group) === keptId);
  if (index < 0) return {page, index: null};
  const groups = [...page.groups.slice(0, index), ...remaining, ...page.groups.slice(index + 1)];
  return {page: {...page, groups, total: page.total - 1 + remaining.length}, index};
}

/** Take rulings back: those of one answer (with the record it kept) or of one Restore. */
export function useDuplicateUndo(projectId: string, onUndone?: (keptId: string) => void) {
  const queryClient = useQueryClient();
  return useMutation<DuplicateUndoResult, ApiError, {verdictIds: string[]; keptId?: string}>({
    mutationFn: ({verdictIds}) => unwrap(postDuplicateUndo(projectId, verdictIds)),
    onSuccess: (_result, {keptId}) => {
      if (keptId) onUndone?.(keptId);
    },
    // A refusal means something moved under the caller: refetch on failure too.
    onSettled: () => void invalidateScreening(queryClient, projectId),
  });
}

export function useDuplicateRestore(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<DuplicateRestoreResult, ApiError, string>({
    mutationFn: (articleId) => unwrap(postDuplicateRestore(projectId, articleId)),
    onSettled: (_result, error, articleId) => {
      // Restored, or not removed anymore: its row leaves before the list is read again.
      if (!error || error.code === 'DUPLICATE_NOT_REMOVED') {
        queryClient.setQueryData<InfiniteData<DuplicateRemovedRead>>(
          screeningKeys.duplicatesRemoved(projectId),
          (list) =>
            list && {
              ...list,
              pages: list.pages.map((page) => ({
                total: page.total - 1,
                items: page.items.filter((item) => item.article_id !== articleId),
              })),
            },
        );
      }
      void invalidateScreening(queryClient, projectId);
    },
  });
}

export function useDuplicateGroups(projectId: string, enabled: boolean, article: string | null) {
  const queryClient = useQueryClient();
  const [where, setWhere] = useState(() => start(article));
  if (where.asked !== article) setWhere(start(article));

  const query = useQuery({
    queryKey: screeningKeys.duplicateGroups(projectId, where.request),
    queryFn: () => unwrap(fetchDuplicateGroups(projectId, where.request)),
    enabled: enabled && Boolean(projectId),
    // Writes made elsewhere never reach this cache. Not `refetchOnMount`: going back to a
    // page mounts nothing, and reads again only when its cached data is stale.
    staleTime: 0,
  });
  const page = query.data;
  const spot = page ? settle(where, page, query.isFetching) : null;
  if (spot && spot.where !== where) setWhere(spot.where);
  const index = spot?.index ?? null;
  const group = page && index !== null ? page.groups[index] : undefined;
  const place = page && index !== null ? page.offset + index : null;

  const hold = (held: string) => setWhere((now) => ({...now, held, at: null}));
  const next = () => {
    if (!page || index === null) return;
    if (index + 1 < page.groups.length) hold(keptOf(page.groups[index + 1]));
    else if (page.offset + page.groups.length < page.total) {
      setWhere({...where, request: {offset: page.offset + page.groups.length}, held: null, at: null});
    }
  };
  const previous = () => {
    if (!page || index === null) return;
    if (index > 0) hold(keptOf(page.groups[index - 1]));
    else if (page.offset > 0) {
      const request = {offset: Math.max(0, page.offset - GROUPS_PAGE)};
      setWhere({...where, request, held: null, at: page.offset - 1});
    }
  };

  /** `next` is the group to ask now: what is left of the answered one, else the one after it. */
  const answer = useMutation<DuplicateAnswerResult & {next: DuplicateGroupRead | undefined}, ApiError, DuplicateAnswerCreate>({
    mutationFn: async (body) => {
      const result = await unwrap(postDuplicateAnswer(projectId, body));
      const key = screeningKeys.duplicateGroups(projectId, where.request);
      const read = queryClient.getQueryData<DuplicateGroupsRead>(key);
      const after = read ? answered(read, body.kept_article_id, result.remaining) : null;
      const following = after && after.index !== null ? after.page.groups[after.index] : undefined;
      const ask = result.remaining[0] ?? following;
      if (after && after.index !== null) {
        queryClient.setQueryData(key, after.page);
        setWhere((now) => ({
          ...now,
          held: ask ? keptOf(ask) : null,
          at: ask || after.index === null ? null : after.page.offset + after.index,
        }));
      }
      return {...result, next: ask};
    },
    // A refusal means the groups moved under the caller: refetch on failure too.
    onSettled: () => void invalidateScreening(queryClient, projectId),
  });

  const undo = useDuplicateUndo(projectId, (keptId) => {
    const request = {article: keptId};
    // A page read before the Undo would show the group as it was.
    queryClient.removeQueries({queryKey: screeningKeys.duplicateGroups(projectId, request), type: 'inactive'});
    setWhere((now) => ({...now, request, held: keptId, at: null}));
  });

  return {
    group,
    /** Its place among all groups, from 0. */
    index: place,
    total: page?.total,
    isPending: query.isPending || (Boolean(page?.total) && !group),
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
    hasNext: page !== undefined && place !== null && place + 1 < page.total,
    hasPrevious: place !== null && place > 0,
    next,
    previous,
    answer,
    undo,
  };
}

/** What the Duplicates screen shows and does with its group, whether it waits or a person chose it. */
export type GroupOnScreen = Omit<ReturnType<typeof useDuplicateGroups>, 'total'> & {total?: number};

const stay = () => undefined;

/** The articles `chosen` as one group. Once answered it is gone, until Undo brings it back. */
export function useChosenGroup(projectId: string, chosen: readonly string[]): GroupOnScreen {
  const queryClient = useQueryClient();
  const [isAnswered, setAnswered] = useState(false);
  const request = {chosen};
  const query = useQuery({
    queryKey: screeningKeys.duplicateGroups(projectId, request),
    queryFn: () => unwrap(fetchDuplicateGroups(projectId, request)),
    enabled: Boolean(projectId) && !isAnswered,
    staleTime: 0,
  });
  const answer = useMutation<DuplicateAnswerResult & {next: undefined}, ApiError, DuplicateAnswerCreate>({
    mutationFn: async (body) => ({
      ...(await unwrap(postDuplicateAnswer(projectId, {...body, chosen: [...chosen]}))),
      next: undefined,
    }),
    onSuccess: () => {
      setAnswered(true);
      // One of them may be removed now, so the refresh below must not ask for them as a group again.
      queryClient.removeQueries({queryKey: screeningKeys.duplicateGroups(projectId, request), exact: true});
    },
    onSettled: () => void invalidateScreening(queryClient, projectId),
  });
  const undo = useDuplicateUndo(projectId, () => setAnswered(false));

  return {
    // A read that failed says that one of them cannot be compared any more.
    group: isAnswered || query.isError ? undefined : query.data?.groups[0],
    index: null,
    total: isAnswered ? 0 : undefined,
    isPending: !isAnswered && query.isPending,
    isError: !isAnswered && query.isError,
    error: query.error,
    refetch: query.refetch,
    hasNext: false,
    hasPrevious: false,
    next: stay,
    previous: stay,
    answer,
    undo,
  };
}

/** Every removed record's id, for a manager: the report picker never offers one. The Articles list, which
 *  every member reads, has `useListedDuplicates`. */
export function useRemovedDuplicateIds(projectId: string) {
  return useQuery({
    queryKey: screeningKeys.duplicatesRemovedIds(projectId),
    queryFn: () => unwrap(fetchRemovedDuplicateIds(projectId)),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
  });
}

/** The removed records, newest first, a page at a time. */
export function useDuplicateRemoved(projectId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: screeningKeys.duplicatesRemoved(projectId),
    queryFn: ({pageParam}) => unwrap(fetchDuplicateRemoved(projectId, pageParam)),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const read = pages.reduce((count, page) => count + page.items.length, 0);
      return last.items.length > 0 && read < last.total ? read : undefined;
    },
    enabled: enabled && Boolean(projectId),
    refetchOnMount: 'always',
  });
}
