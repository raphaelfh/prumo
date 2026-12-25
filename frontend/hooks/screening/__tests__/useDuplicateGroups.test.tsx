/**
 * The groups read: the group on screen is held by its kept record, never by its place,
 * across refetches, pages, answers and Undo. Plus the removed reads.
 */
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useDuplicateGroups, useDuplicateRemoved, useRemovedDuplicateIds} from '@/hooks/screening/useDuplicateGroups';
import {queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {DuplicateGroupRead} from '@/services/duplicateGroupsService';
import {group} from '@/test/helpers/duplicateGroups';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

const BASE = '*/api/v1/projects/:projectId/duplicates';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});

/** The server's groups, in its order; a page holds 20 from `offset`, or from the group holding `article`. */
let groups: DuplicateGroupRead[] = [];
let asked: string[] = [];

const keptOf = (g: DuplicateGroupRead) => g.copies[0].article_id;
const named = (n: number) => group(`k${n}`, [`c${n}`]);

beforeEach(() => {
  groups = [1, 2, 3].map(named);
  asked = [];
  server.use(
    http.get(`${BASE}/groups`, ({request}) => {
      const params = new URL(request.url).searchParams;
      asked.push(params.toString());
      const article = params.get('article');
      const found = groups.findIndex((g) => g.copies.some((c) => c.article_id === article));
      const offset = article ? Math.max(found, 0) : Number(params.get('offset') ?? 0);
      return ok({total: groups.length, offset, groups: groups.slice(offset, offset + 20)});
    }),
  );
});

function setup(article: string | null = null) {
  const {wrapper, queryClient} = createQueryWrapper();
  const hook = renderHook(() => useDuplicateGroups('p1', true, article), {wrapper});
  const kept = () => hook.result.current.group && keptOf(hook.result.current.group);
  const shows = (id: string | undefined) => waitFor(() => expect(kept()).toBe(id));
  const refetch = () => act(() => queryClient.refetchQueries({queryKey: screeningKeys.duplicates('p1')}));
  const next = () => act(() => hook.result.current.next());
  const previous = () => act(() => hook.result.current.previous());
  return {hook, queryClient, kept, shows, refetch, next, previous};
}

describe('useDuplicateGroups', () => {
  it('shows the first group and its place', async () => {
    const {hook, shows} = setup();
    await shows('k1');
    expect(hook.result.current).toMatchObject({index: 0, total: 3, hasNext: true, hasPrevious: false});
  });

  it('keeps the same group after the list is reordered', async () => {
    const {hook, shows, next, refetch} = setup();
    await shows('k1');
    next();
    await shows('k2');
    groups = [named(2), named(3), named(1)];
    await refetch();
    await shows('k2');
    expect(hook.result.current.index).toBe(0);
  });

  it('looks up the held group when it left the page', async () => {
    groups = Array.from({length: 25}, (_, i) => named(i + 1));
    const {hook, shows, refetch} = setup();
    await shows('k1');
    groups = [...groups.slice(1), groups[0]];
    await refetch();
    await waitFor(() => expect(asked).toContain('limit=20&article=k1'));
    await shows('k1');
    expect(hook.result.current.index).toBe(24);
  });

  it('reaches group 21 by next, and comes back by previous', async () => {
    groups = Array.from({length: 25}, (_, i) => named(i + 1));
    const {hook, shows, next, previous} = setup();
    await shows('k1');
    for (let n = 2; n <= 21; n += 1) {
      next();
      await shows(`k${n}`);
    }
    expect(hook.result.current.index).toBe(20);
    previous();
    await shows('k20');
    expect(hook.result.current.index).toBe(19);
  });

  it('opens at the group that holds an article on the third page', async () => {
    groups = Array.from({length: 50}, (_, i) => named(i + 1));
    const {hook, shows} = setup('c45');
    await shows('k45');
    expect(hook.result.current.index).toBe(44);
  });

  it('takes the next group to ask from the answer', async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/answers`, async ({request}) => {
        body = await request.json();
        const left = group('k1', ['z1'], 'v2');
        groups = [named(2), named(3), left];
        return ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: [left]});
      }),
    );
    const {hook, shows} = setup();
    await shows('k1');
    const sent = {version: 'v-k1', kept_article_id: 'k1', same: ['c1'], different: []};
    const result = await act(() => hook.result.current.answer.mutateAsync(sent));
    expect(body).toMatchObject(sent);
    expect(keptOf(result.next!)).toBe('k1');
    await waitFor(() => expect(hook.result.current.group?.version).toBe('v2'));
  });

  it('goes to the next in order when nothing is left, and refetches the screening family', async () => {
    server.use(
      http.post(`${BASE}/answers`, () => {
        groups = [named(1), named(3)];
        return ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: []});
      }),
    );
    const {hook, queryClient, shows, next} = setup();
    await shows('k1');
    next();
    await shows('k2');
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const result = await act(() =>
      hook.result.current.answer.mutateAsync({version: 'v-k2', kept_article_id: 'k2', same: ['c2'], different: []}),
    );
    expect(keptOf(result.next!)).toBe('k3');
    await shows('k3');
    expect(spy).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
  });

  it('goes to the next page when the answered group was the last of its page', async () => {
    groups = Array.from({length: 25}, (_, i) => named(i + 1));
    server.use(
      http.post(`${BASE}/answers`, () => {
        groups = groups.filter((g) => keptOf(g) !== 'k20');
        return ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: []});
      }),
    );
    const {hook, shows, next} = setup();
    await shows('k1');
    for (let n = 2; n <= 20; n += 1) {
      next();
      await shows(`k${n}`);
    }
    await act(() =>
      hook.result.current.answer.mutateAsync({version: 'v-k20', kept_article_id: 'k20', same: ['c20'], different: []}),
    );
    await shows('k21');
  });

  it('shows the group of the kept record just undone', async () => {
    let body: unknown;
    groups = [named(2), named(3)];
    server.use(
      http.post(`${BASE}/undo`, async ({request}) => {
        body = await request.json();
        groups = [named(2), named(3), named(1)];
        return ok({written: 1});
      }),
    );
    const {hook, shows} = setup();
    await shows('k2');
    await act(() => hook.result.current.undo.mutateAsync({verdictIds: ['v1'], keptId: 'k1'}));
    expect(body).toEqual({verdict_ids: ['v1']});
    await shows('k1');
  });

  it('shows the undone group again when the page on screen was already read by its id', async () => {
    server.use(
      http.post(`${BASE}/answers`, () => {
        groups = [named(2), named(3)];
        return ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: []});
      }),
      http.post(`${BASE}/undo`, () => {
        groups = [named(2), named(3), named(1)];
        return ok({written: 1});
      }),
    );
    const {hook, shows, queryClient} = setup('k1');
    await shows('k1');
    await act(() =>
      hook.result.current.answer.mutateAsync({version: 'v-k1', kept_article_id: 'k1', same: ['c1'], different: []}),
    );
    await shows('k2');
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await act(() => hook.result.current.undo.mutateAsync({verdictIds: ['v1'], keptId: 'k1'}));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await shows('k1');
  });

  it('reads a page again when it comes back to it, under the defaults of the app', async () => {
    groups = Array.from({length: 25}, (_, i) => named(i + 1));
    const {hook, queryClient, shows, next} = setup('k20');
    queryClient.setDefaultOptions(queryDefaultOptions);
    await shows('k20');
    // Page two was read a moment ago; another manager has settled group 21 since.
    queryClient.setQueryData(screeningKeys.duplicateGroups('p1', {offset: 20}), {
      total: 25,
      offset: 20,
      groups: groups.slice(20),
    });
    hook.rerender();
    act(() => hook.result.current.previous());
    await shows('k19');
    groups = groups.filter((g) => keptOf(g) !== 'k21');
    asked = [];
    next();
    await shows('k20');
    next();
    await waitFor(() => expect(asked).toContain('limit=20&offset=20'));
  });

  it('falls to the first group when the held one is gone', async () => {
    const {shows, next, refetch} = setup();
    await shows('k1');
    next();
    await shows('k2');
    groups = [named(1), named(3)];
    await refetch();
    await shows('k1');
  });

  it('shows nothing when no group waits', async () => {
    groups = [];
    const {hook} = setup();
    await waitFor(() => expect(hook.result.current.total).toBe(0));
    expect(hook.result.current.group).toBeUndefined();
    expect(hook.result.current).toMatchObject({hasNext: false, hasPrevious: false});
  });
});

describe('the removed reads', () => {
  it('reads every removed id', async () => {
    server.use(http.get(`${BASE}/removed/ids`, () => ok({article_ids: ['a', 'b']})));
    const {wrapper} = createQueryWrapper();
    const {result} = renderHook(() => useRemovedDuplicateIds('p1'), {wrapper});
    await waitFor(() => expect(result.current.data).toEqual({article_ids: ['a', 'b']}));
  });

  it('reads the removed records a page at a time', async () => {
    server.use(
      http.get(`${BASE}/removed`, ({request}) => {
        const offset = Number(new URL(request.url).searchParams.get('offset'));
        return ok({total: 2, items: [{article_id: `r${offset}`}]});
      }),
    );
    const {wrapper} = createQueryWrapper();
    const {result} = renderHook(() => useDuplicateRemoved('p1', true), {wrapper});
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(result.current.data?.pages.flatMap((p) => p.items.map((i) => i.article_id))).toEqual(['r0', 'r1']);
  });
});
