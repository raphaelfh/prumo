import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/services/llmConnectionsService', () => ({
  fetchMyConnections: vi.fn(),
  fetchProjectConnections: vi.fn(),
  addConnection: vi.fn(),
}));

import {meKeys, projectKeys} from '@/lib/query-keys';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {screeningKeys} from '@/lib/query-keys/screening';
import {addConnection, fetchMyConnections, fetchProjectConnections} from '@/services/llmConnectionsService';
import {useAddConnection, useMyConnections} from '@/hooks/user/useLlmConnections';
import {useProjectConnections} from '@/hooks/project/useProjectConnections';

function wrapper() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('connection hooks', () => {
  it('keys come from the factories', () => {
    expect(meKeys.connections()).toEqual(['me', 'connections']);
    expect(projectKeys.connections('p1')).toEqual(['projects', 'connections', 'p1']);
  });

  it('a failed read is the query error state', async () => {
    vi.mocked(fetchMyConnections).mockResolvedValue({ok: false, error: new Error('x')});
    const {result} = renderHook(() => useMyConnections(), {wrapper: wrapper()});
    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('project connections stay disabled without a project id', () => {
    const {result} = renderHook(() => useProjectConnections(null), {wrapper: wrapper()});
    expect(result.current.fetchStatus).toBe('idle');
    expect(fetchProjectConnections).not.toHaveBeenCalled();
  });

  it.each([null, 'p1'])('a new key has every part that uses the AI ask again whether it can run (project %s)', async (projectId) => {
    vi.mocked(addConnection).mockResolvedValue({ok: true, data: 'works'});
    const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
    const reads = [meKeys.connections(), projectKeys.connections('p1'), projectKeys.llmEngine('p1'), protocolKeys.draft('p1'), screeningKeys.project('p1')];
    reads.forEach((key) => client.setQueryData(key, {}));
    const w = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const {result} = renderHook(() => useAddConnection(projectId), {wrapper: w});
    const body = {provider: 'openai', label: 'x', api_key: 'k', base_url: null, allowed_models: []};
    await act(() => result.current.mutateAsync(body));
    expect(addConnection).toHaveBeenCalledWith(projectId, body);
    reads.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
  });
});
