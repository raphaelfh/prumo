import {onlineManager, QueryClientProvider, useMutation, useQuery, type InvalidateQueryFilters} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {articleKeys} from '@/lib/query-keys';

const KEY = ['records'];

/** A list whose reads answer by hand, in the app's own client. */
function setup({enabled = true} = {}) {
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  const reads: Array<{answer: (value: string) => void; signal: AbortSignal}> = [];
  const queryFn = ({signal}: {signal: AbortSignal}) =>
    new Promise<string>((resolve) => reads.push({answer: resolve, signal}));
  const seen: Array<{error: unknown; data: string | undefined}> = [];
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const {result} = renderHook(
    () => {
      const query = useQuery({queryKey: KEY, queryFn, enabled});
      seen.push({error: query.error, data: query.data});
      return query;
    },
    {wrapper},
  );
  const invalidate = (filters: InvalidateQueryFilters = {}) =>
    act(async () => void client.invalidateQueries({queryKey: KEY, ...filters}));
  const answer = (index: number, value: string) => act(async () => reads[index].answer(value));
  return {client, reads, seen, result, invalidate, answer, queryFn};
}

describe('AppQueryClient', () => {
  it('a write that ends during the first read shows the new data', async () => {
    const {reads, seen, result, invalidate, answer} = setup();
    expect(reads).toHaveLength(1);
    await invalidate();
    expect(reads).toHaveLength(2);
    expect(reads[0].signal.aborted).toBe(true);
    await answer(1, 'new');
    await answer(0, 'old');
    await waitFor(() => expect(result.current.data).toBe('new'));
    // Neither the old list nor an error was on screen in between.
    expect(new Set(seen.map(({data}) => data))).toEqual(new Set([undefined, 'new']));
    expect(seen.every(({error}) => error === null)).toBe(true);
  });

  it('a caller waiting for that first read gets the new data', async () => {
    const {client, reads, invalidate, answer, queryFn} = setup();
    const waiting = client.fetchQuery({queryKey: KEY, queryFn});
    expect(reads).toHaveLength(1);
    await invalidate();
    await answer(1, 'new');
    await expect(waiting).resolves.toBe('new');
  });

  it('a query with data is refetched once', async () => {
    const {reads, result, invalidate, answer} = setup();
    await answer(0, 'first');
    await waitFor(() => expect(result.current.data).toBe('first'));
    await invalidate();
    expect(reads).toHaveLength(2);
    await answer(1, 'second');
    await waitFor(() => expect(result.current.data).toBe('second'));
    expect(reads).toHaveLength(2);
  });

  it.each([
    ["`refetchType: 'none'`", {refetchType: 'none'}],
    ["`refetchType: 'inactive'`", {refetchType: 'inactive'}],
    ['another key', {queryKey: articleKeys.all}],
  ] satisfies Array<[string, InvalidateQueryFilters]>)('%s cancels nothing', async (_name, filters) => {
    const {reads, result, invalidate, answer} = setup();
    await invalidate(filters);
    expect(reads).toHaveLength(1);
    expect(reads[0].signal.aborted).toBe(false);
    await answer(0, 'first');
    await waitFor(() => expect(result.current.data).toBe('first'));
  });

  it('a first read that nothing would start again is left alone', async () => {
    // Asked for by hand on a switched-off query: an invalidation does not refetch it.
    const {reads, result, invalidate, answer} = setup({enabled: false});
    act(() => void result.current.refetch());
    expect(reads).toHaveLength(1);
    await invalidate();
    expect(reads[0].signal.aborted).toBe(false);
    await answer(0, 'first');
    await waitFor(() => expect(result.current.data).toBe('first'));
  });
});

describe('without a network', () => {
  afterEach(() => onlineManager.setOnline(true));
  const mount = <T,>(hook: () => T) => {
    const client = new AppQueryClient({defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}}});
    return renderHook(hook, {
      wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    }).result;
  };

  it('a read fails instead of waiting in silence, and is read again when the network is back', async () => {
    onlineManager.setOnline(false);
    const queryFn = vi.fn().mockRejectedValueOnce(new Error('no network')).mockResolvedValue('rows');
    const result = mount(() => useQuery({queryKey: KEY, queryFn}));
    await waitFor(() => expect(result.current.isError).toBe(true));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toBe('rows'));
  });

  it('a write fails and says so instead of being sent some time later', async () => {
    onlineManager.setOnline(false);
    const onError = vi.fn();
    const result = mount(() => useMutation({mutationFn: () => Promise.reject(new Error('no network')), onError}));
    act(() => result.current.mutate());
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  });
});
