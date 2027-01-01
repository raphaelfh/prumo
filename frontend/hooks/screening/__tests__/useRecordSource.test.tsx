import {QueryClientProvider} from '@tanstack/react-query';
import {renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useRecordSource} from '@/hooks/screening/useRecordSource';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

const URL = '*/api/v1/projects/p1/record-sources';
const hook = () => renderHook(() => useRecordSource('p1'), {wrapper: createQueryWrapper().wrapper}).result;

describe('useRecordSource', () => {
  it('names a file by the source of its search, and any other record by how it came in', async () => {
    server.use(
      http.get(URL, () =>
        HttpResponse.json({
          ok: true,
          data: {
            sources: [
              {source: 'embase', label: null, article_ids: ['a1']},
              {source: 'other', label: 'PsycINFO', article_ids: ['a2']},
            ],
          },
        }),
      ),
    );
    const sourceOf = hook();
    await waitFor(() => expect(sourceOf.current('a1', 'RIS')).toBe('Embase'));
    expect(sourceOf.current('a2', 'ZOTERO')).toBe('PsycINFO');
    expect(sourceOf.current('a3', 'RIS')).toBe('Source not recorded');
    expect(sourceOf.current('a4', 'ZOTERO')).toBe('Zotero, source not recorded');
    expect(sourceOf.current('a5', 'clinicaltrials')).toBe('ClinicalTrials.gov');
    expect(sourceOf.current('a6', null)).toBe('Manual');
  });

  it('never says that no source was recorded before it knows', async () => {
    let asked = 0;
    server.use(
      http.get(URL, () => {
        asked += 1;
        return HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500});
      }),
    );
    const sourceOf = hook();
    expect(sourceOf.current('a1', 'RIS')).toBe('–');
    expect(sourceOf.current('a2', 'PUBMED')).toBe('PubMed');
    await waitFor(() => expect(asked).toBe(1));
    expect(sourceOf.current('a1', 'RIS')).toBe('–');
  });

  it('reads the names again with the list beside them: a colleague imported since', async () => {
    let sources: object[] = [];
    server.use(http.get(URL, () => HttpResponse.json({ok: true, data: {sources}})));
    // The app keeps a read for five minutes.
    const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const first = renderHook(() => useRecordSource('p1'), {wrapper});
    await waitFor(() => expect(first.result.current('a1', 'RIS')).toBe('Source not recorded'));
    first.unmount();

    sources = [{source: 'embase', label: null, article_ids: ['a1']}];
    const again = renderHook(() => useRecordSource('p1'), {wrapper});
    await waitFor(() => expect(again.result.current('a1', 'RIS')).toBe('Embase'));
  });
});
