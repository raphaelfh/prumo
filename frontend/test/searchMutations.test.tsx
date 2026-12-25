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
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const started = {search_id: 's1', sync_run_id: null, count: 0, import_status: null};

const MUTATIONS: [string, () => {mutateAsync: (input: string) => Promise<unknown>}, string, string][] = [
  ['run', () => useRunPubmedQuery('p1'), '*/api/v1/projects/p1/searches/pubmed', 'asthma'],
  ['retry', () => useRetrySearchImport('p1'), '*/api/v1/projects/p1/searches/s1/import', 's1'],
  // The same write as `run`, from the text a row kept.
  ['run again', () => useRunPubmedQuery('p1'), '*/api/v1/projects/p1/searches/pubmed', 'asthma AND hea*'],
];

const KEYS = [screeningKeys.searches, screeningKeys.methods, screeningKeys.prisma, screeningKeys.overview];

describe.each(MUTATIONS)('%s', (_name, useIt, url, input) => {
  it.each([
    ['a success', () => HttpResponse.json({ok: true, data: started}, {status: 202})],
    ['an error', () => HttpResponse.json({ok: false, error: {code: 'CONFLICT', message: 'x'}}, {status: 409})],
  ])('marks searches, methods, PRISMA and the Overview after %s', async (_label, answer) => {
    server.use(http.post(url, answer));
    const client = new QueryClient({defaultOptions: {mutations: {retry: false}}});
    for (const key of KEYS) client.setQueryData(key('p1'), {});
    const {result} = renderHook(useIt, {
      wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

    await act(() => result.current.mutateAsync(input).catch(() => undefined));

    for (const key of KEYS) expect(client.getQueryState(key('p1'))?.isInvalidated).toBe(true);
    client.clear();
  });
});
