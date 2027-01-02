import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useSourcesQuery} from '@/hooks/protocol/useProtocolQuery';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {lostAnswer, refusal} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

function start(fail: (() => Response) | null = null) {
  const {query, handlers} = createProtocolServer();
  query.read = protocolQueryRead({databases: ['Embase']});
  query.fail = fail;
  server.use(...handlers);
  const client = new QueryClient();
  const {result} = renderHook(() => useSourcesQuery('p1', true), {
    wrapper: ({children}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return {query, result};
}

it('no such project for this person is a failure, asked once', async () => {
  const {query, result} = start(() => refusal(404, 'NOT_FOUND'));
  await waitFor(() => expect(result.current.error).not.toBeNull());
  expect(result.current.read).toBeNull();
  expect(query.gets).toBe(1);
});

it('a later read that fails says so and keeps the earlier answer', async () => {
  const {query, result} = start();
  await waitFor(() => expect(result.current.read?.databases).toEqual(['Embase']));
  query.fail = lostAnswer;
  await act(() => result.current.reload());
  await waitFor(() => expect(result.current.error).not.toBeNull());
  expect(result.current).toMatchObject({read: {databases: ['Embase']}});
});
