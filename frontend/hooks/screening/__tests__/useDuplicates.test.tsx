/**
 * The duplicates read is enabled on demand, and a verdict write refetches the
 * whole screening family (records, counts and the pair list all move). A duplicate
 * check is asked for once when none ran on today's rules, polled while it is on its
 * way, and refetches the same family once when it ends.
 */
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {CHECK_POLL_MS, useDuplicateCheck, useDuplicates, useDuplicateVerdicts} from '@/hooks/screening/useDuplicates';
import {queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {DuplicatesRead} from '@/services/duplicatesService';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

const DUPLICATES_URL = '*/api/v1/projects/:projectId/duplicates';
const VERDICTS_URL = '*/api/v1/projects/:projectId/duplicates/verdicts';
const CHECK_URL = '*/api/v1/projects/:projectId/duplicates/check';

type Check = DuplicatesRead['check'];
const DONE: Check = {status: 'done', finished_at: '2026-10-01T10:00:00Z', records: 8, outdated: false};
const NEVER: Check = {...DONE, status: 'never', finished_at: null};
const PENDING: Check = {...DONE, status: 'pending', finished_at: null};
const READ: DuplicatesRead = {check: DONE, open: [], resolved: []};

describe('useDuplicates', () => {
  it('returns the read', async () => {
    server.use(http.get(DUPLICATES_URL, () => HttpResponse.json({ok: true, data: READ})));
    const {wrapper} = createQueryWrapper();
    const {result} = renderHook(() => useDuplicates('p1', true), {wrapper});
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(READ);
  });

  it('sends nothing while disabled', async () => {
    let calls = 0;
    server.use(
      http.get(DUPLICATES_URL, () => {
        calls += 1;
        return HttpResponse.json({ok: true, data: READ});
      }),
    );
    const {wrapper} = createQueryWrapper();
    const {result} = renderHook(() => useDuplicates('p1', false), {wrapper});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.fetchStatus).toBe('idle');
    expect(calls).toBe(0);
  });
});

describe('useDuplicateVerdicts', () => {
  it('posts {items} and invalidates the screening family of the project', async () => {
    let body: unknown;
    server.use(
      http.post(VERDICTS_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: {written: 1, enrolled_kept: 0}});
      }),
    );
    const {wrapper, queryClient} = createQueryWrapper();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const {result} = renderHook(() => useDuplicateVerdicts('p1'), {wrapper});
    const items = [{article_id: 'a', kept_article_id: 'b', verdict: 'duplicate' as const}];

    act(() => result.current.mutate(items));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(body).toEqual({items});
    await waitFor(() => expect(spy).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')}));
  });
});

describe('useDuplicateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers({shouldAdvanceTime: true});
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** `state.check` is what the next read answers; a POST answers `answer`. */
  function setup(check: Check, enabled = true, answer: () => Response = () => HttpResponse.json({ok: true, data: PENDING}, {status: 202})) {
    const state = {check, reads: 0, posts: 0};
    server.use(
      http.get(DUPLICATES_URL, () => {
        state.reads += 1;
        return HttpResponse.json({ok: true, data: {...READ, check: state.check}});
      }),
      http.post(CHECK_URL, () => {
        state.posts += 1;
        return answer();
      }),
    );
    const {wrapper, queryClient} = createQueryWrapper();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const hook = renderHook(
      ({projectId}: {projectId: string}) => ({
        check: useDuplicateCheck(projectId, enabled),
        read: useDuplicates(projectId, enabled),
      }),
      {wrapper, initialProps: {projectId: 'p1'}},
    );
    const poll = () => act(async () => void (await vi.advanceTimersByTimeAsync(CHECK_POLL_MS + 50)));
    return {state, invalidate, hook, poll, queryClient};
  }

  it.each([
    ['never', NEVER],
    ['outdated', {...DONE, outdated: true}],
  ])('asks for a check once when it is %s', async (_name, check) => {
    const {state, invalidate, poll} = setup(check);
    await waitFor(() => expect(state.posts).toBe(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')}));
    // The server still answers the old state: no second request comes of it.
    await poll();
    await poll();
    expect(state.posts).toBe(1);
  });

  it.each([
    ['done', DONE],
    ['failed', {...DONE, status: 'failed' as const}],
    ['on its way with the old rules', {...PENDING, outdated: true}],
  ])('asks for nothing when it is %s', async (_name, check) => {
    const {state, hook, poll} = setup(check);
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    await poll();
    expect(state.posts).toBe(0);
  });

  it('reads and asks for nothing while disabled', async () => {
    const {state, poll} = setup(NEVER, false);
    await poll();
    expect(state).toMatchObject({reads: 0, posts: 0});
  });

  it('reads again and asks once when it is enabled over a read still fresh in the cache', async () => {
    const state = {reads: 0, posts: 0};
    server.use(
      http.get(DUPLICATES_URL, () => {
        state.reads += 1;
        return HttpResponse.json({ok: true, data: {...READ, check: NEVER}});
      }),
      http.post(CHECK_URL, () => {
        state.posts += 1;
        return HttpResponse.json({ok: true, data: PENDING}, {status: 202});
      }),
    );
    const {wrapper, queryClient} = createQueryWrapper();
    // The app's own defaults: under them a read made by another screen stays fresh for minutes.
    queryClient.setDefaultOptions(queryDefaultOptions);
    queryClient.setQueryData(screeningKeys.duplicates('p1'), {...READ, check: NEVER});
    // The tab learns that the caller is a manager only after it mounts.
    const {rerender} = renderHook(({enabled}) => useDuplicateCheck('p1', enabled), {
      wrapper,
      initialProps: {enabled: false},
    });
    expect(state).toEqual({reads: 0, posts: 0});
    rerender({enabled: true});
    await waitFor(() => expect(state.posts).toBe(1));
    expect(state.reads).toBeGreaterThan(0);
  });

  it.each([403, 404])('stops polling when the read is refused (%s)', async (status) => {
    const {state, hook, poll} = setup({...PENDING, status: 'running'});
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    server.use(
      http.get(DUPLICATES_URL, () => {
        state.reads += 1;
        return HttpResponse.json({ok: false, error: {code: 'X', message: 'X'}}, {status});
      }),
    );
    await poll();
    await waitFor(() => expect(hook.result.current.read.isError).toBe(true));
    const after = state.reads;
    await poll();
    await poll();
    expect(state.reads).toBe(after);
  });

  it('keeps polling after a read that merely failed', async () => {
    const {state, hook, poll} = setup({...PENDING, status: 'running'});
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    server.use(http.get(DUPLICATES_URL, () => HttpResponse.json({ok: false}, {status: 500}), {once: true}));
    await poll();
    await waitFor(() => expect(hook.result.current.read.isError).toBe(true));
    const after = state.reads;
    await poll();
    await waitFor(() => expect(state.reads).toBeGreaterThan(after));
    await waitFor(() => expect(hook.result.current.read.isError).toBe(false));
  });

  it('asks once for each project it is given', async () => {
    const {state, hook} = setup(NEVER);
    await waitFor(() => expect(state.posts).toBe(1));
    hook.rerender({projectId: 'p2'});
    await waitFor(() => expect(state.posts).toBe(2));
  });

  it('polls while the check is on its way, and refetches the screening family once when it ends', async () => {
    const {state, invalidate, hook, poll, queryClient} = setup(PENDING);
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    const first = state.reads;
    state.check = {...PENDING, status: 'running'};
    await poll();
    await waitFor(() => expect(state.reads).toBeGreaterThan(first));
    expect(invalidate).not.toHaveBeenCalled();

    state.check = {...DONE, finished_at: '2026-10-02T10:00:00Z'};
    await poll();
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const after = state.reads;
    await poll();
    await poll();
    expect(state.reads).toBe(after);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('refetches the family when the check fails too', async () => {
    const {state, invalidate, hook, poll} = setup({...PENDING, status: 'running'});
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    state.check = {...DONE, status: 'failed'};
    await poll();
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it('refetches the family for a check that began and ended between two reads', async () => {
    const {state, invalidate, hook} = setup(DONE);
    await waitFor(() => expect(hook.result.current.read.isSuccess).toBe(true));
    state.check = {...DONE, finished_at: '2026-10-02T10:00:00Z'};
    await act(async () => void (await hook.result.current.read.refetch()));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it('refetches after the POST and again when the check had already ended by then', async () => {
    const {state, invalidate} = setup(NEVER, true, () => {
      state.check = {...DONE, finished_at: '2026-10-02T10:00:00Z'};
      return HttpResponse.json({ok: true, data: PENDING}, {status: 202});
    });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
    expect(state.posts).toBe(1);
  });

  it('says that the request was refused, and asks again only when told to', async () => {
    const {state, hook, poll} = setup(NEVER, true, () =>
      HttpResponse.json({ok: false, error: {code: 'X', message: 'X'}}, {status: 500}),
    );
    await waitFor(() => expect(hook.result.current.check.requestFailed).toBe(true));
    await poll();
    expect(state.posts).toBe(1);
    act(() => hook.result.current.check.request());
    await waitFor(() => expect(state.posts).toBe(2));
  });
});
