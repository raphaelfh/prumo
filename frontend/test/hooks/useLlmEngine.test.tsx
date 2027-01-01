import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/services/llmEngineService', () => ({
  fetchLlmEngine: vi.fn(),
  setMyEngine: vi.fn(),
  clearMyEngine: vi.fn(),
}));

import {projectKeys} from '@/lib/query-keys';
import {clearMyEngine, fetchLlmEngine, setMyEngine} from '@/services/llmEngineService';
import {useClearMyEngine, useLlmEngine, useSetMyEngine} from '@/hooks/extraction/useLlmEngine';

function harness() {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return {wrapper, queryClient};
}

describe('useLlmEngine / useSetMyEngine', () => {
  it('a failed read is the query error state', async () => {
    vi.mocked(fetchLlmEngine).mockResolvedValue({ok: false, error: new Error('x')});
    const {wrapper} = harness();
    const {result} = renderHook(() => useLlmEngine('p1'), {wrapper});
    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it.each([
    ['a missing key', null, 2],
    ['a key', 'project', 1],
  ])('%s: the next place that needs the engine reads it again only when it was missing', async (_name, scope, reads) => {
    const pair = {provider: 'openai', model: 'm', mode: 'fast', retired: false};
    vi.mocked(fetchLlmEngine).mockClear().mockResolvedValue({
      ok: true,
      data: {default: pair, effective: {...pair, connection_id: null}, availability: {openai: scope}} as never,
    });
    const {wrapper} = harness();
    const first = renderHook(() => useLlmEngine('p1'), {wrapper});
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    const second = renderHook(() => useLlmEngine('p1'), {wrapper});
    await waitFor(() => expect(second.result.current.isFetching).toBe(false));
    expect(fetchLlmEngine).toHaveBeenCalledTimes(reads);
  });

  it('a successful write lands on the read key synchronously', async () => {
    const read = {source: 'user'} as never;
    vi.mocked(setMyEngine).mockResolvedValue({ok: true, data: read});
    const {wrapper, queryClient} = harness();
    const {result} = renderHook(() => useSetMyEngine('p1'), {wrapper});
    await act(async () => {
      await result.current.mutateAsync({provider: 'openai', model: 'm', mode: 'fast', connection_id: null});
    });
    expect(queryClient.getQueryData(projectKeys.llmEngine('p1'))).toBe(read);
  });

  it('clearing the row invalidates the engine read', async () => {
    vi.mocked(clearMyEngine).mockResolvedValue({ok: true, data: {cleared: true}});
    const {wrapper, queryClient} = harness();
    queryClient.setQueryData(projectKeys.llmEngine('p1'), {source: 'user'});
    const {result} = renderHook(() => useClearMyEngine('p1'), {wrapper});
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(queryClient.getQueryState(projectKeys.llmEngine('p1'))?.isInvalidated).toBe(true);
  });
});
