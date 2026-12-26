/** Every write of the Search section refreshes the reads that count searches, after a success or a failure. */
import {act, renderHook} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useRetrySearchImport, useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useCorrectSearch, useWithdrawSearch} from '@/hooks/search/useChangeSearch';
import {useLogSearch} from '@/hooks/search/useSearches';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const started = {search_id: 's1', sync_run_id: null, count: 0, import_status: null};

type Write = () => {mutateAsync: (input: never) => Promise<unknown>};

const MUTATIONS: [string, Write, string, unknown][] = [
  ['run', () => useRunPubmedQuery('p1'), '*/api/v1/projects/p1/searches/pubmed', {query: 'asthma'}],
  ['retry', () => useRetrySearchImport('p1'), '*/api/v1/projects/p1/searches/s1/import', 's1'],
  // The same write as `run`, from the text a row kept.
  ['run again', () => useRunPubmedQuery('p1'), '*/api/v1/projects/p1/searches/pubmed', {query: 'asthma AND hea*'}],
  ['log', () => useLogSearch('p1'), '*/api/v1/projects/p1/searches', {source: 'embase', searched_on: '2026-12-01', reported_count: 0}],
  ['correct', () => useCorrectSearch('p1'), '*/api/v1/projects/p1/searches/s1', {id: 's1', body: {platform: 'Ovid'}}],
  ['withdraw', () => useWithdrawSearch('p1'), '*/api/v1/projects/p1/searches/s1/withdraw', 's1'],
];

const KEYS = [screeningKeys.searches, screeningKeys.methods, screeningKeys.prisma, screeningKeys.overview];

describe.each(MUTATIONS)('%s', (_name, useIt, url, input) => {
  it.each([
    ['a success', () => HttpResponse.json({ok: true, data: started}, {status: 202})],
    ['an error', () => HttpResponse.json({ok: false, error: {code: 'CONFLICT', message: 'x'}}, {status: 409})],
  ])('marks searches, methods, PRISMA and the Overview after %s', async (_label, answer) => {
    server.use(http.post(url, answer), http.patch(url, answer));
    const client = new QueryClient({defaultOptions: {mutations: {retry: false}}});
    for (const key of KEYS) client.setQueryData(key('p1'), {});
    const {result} = renderHook(useIt, {
      wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

    await act(() => result.current.mutateAsync(input as never).catch(() => undefined));

    for (const key of KEYS) expect(client.getQueryState(key('p1'))?.isInvalidated).toBe(true);
    client.clear();
  });
});

describe('the run of a strategy', () => {
  it.each([
    [{query: 'asthma', strategyVersion: 3}, {query_text: 'asthma', strategy_version: 3}],
    [{query: 'asthma'}, {query_text: 'asthma'}],
  ])('sends %o', async (input, body) => {
    const sent: unknown[] = [];
    server.use(
      http.post('*/api/v1/projects/p1/searches/pubmed', async ({request}) => {
        sent.push(await request.json());
        return HttpResponse.json({ok: true, data: started}, {status: 202});
      }),
    );
    const client = new QueryClient();
    const {result} = renderHook(() => useRunPubmedQuery('p1'), {
      wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(() => result.current.mutateAsync(input));
    expect(sent).toEqual([{...body, searched_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)}]);
    client.clear();
  });
});
