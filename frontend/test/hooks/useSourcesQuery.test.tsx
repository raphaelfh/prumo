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
  const seen: boolean[] = [];
  const {result} = renderHook(
    () => {
      const sources = useSourcesQuery('p1', true);
      seen.push(sources.answered);
      return sources;
    },
    {wrapper: ({children}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>},
  );
  return {query, result, seen};
}

it('a missing route is an answer, no error, and stays one while it is asked again', async () => {
  const {query, result, seen} = start(() => refusal(404, 'NOT_FOUND'));
  await waitFor(() => expect(result.current.answered).toBe(true));
  expect(result.current).toMatchObject({read: null, missing: true, error: null});
  expect(query.gets).toBe(1);
  await act(() => result.current.reload());
  expect(query.gets).toBe(2);
  expect(seen.slice(seen.indexOf(true))).not.toContain(false);
  expect(result.current).toMatchObject({missing: true, error: null});
});

it('a later read that fails says so and keeps the earlier answer', async () => {
  const {query, result} = start();
  await waitFor(() => expect(result.current.read?.databases).toEqual(['Embase']));
  query.fail = lostAnswer;
  await act(() => result.current.reload());
  await waitFor(() => expect(result.current.error).not.toBeNull());
  expect(result.current).toMatchObject({answered: true, missing: false, read: {databases: ['Embase']}});
});
