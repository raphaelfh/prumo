/**
 * The Articles page's list query. `ArticlesList` recomputes the PDF badge in
 * an effect keyed on the `articles` reference, so an equal refetch must still
 * yield a new array (structural sharing off).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/projectsService', () => ({loadProjectArticles: vi.fn()}));

import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {loadProjectArticles} from '@/services/projectsService';

function wrapper() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

beforeEach(() => vi.clearAllMocks());

describe('useLibraryArticlesQuery', () => {
  it('an equal refetch re-reads the main-file ids', async () => {
    vi.mocked(loadProjectArticles).mockImplementation(
      async () => ({ok: true, data: [{id: 'a1'}, {id: 'a2'}]}) as never,
    );
    const {result} = renderHook(() => useLibraryArticlesQuery('p1'), {wrapper: wrapper()});
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    const first = result.current.data;

    await result.current.refetch();

    await waitFor(() => expect(result.current.data).not.toBe(first));
    expect(result.current.data).toEqual(first);
  });

  it('surfaces a failed read as an error with no data', async () => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: false, error: new Error('boom')} as never);
    const {result} = renderHook(() => useLibraryArticlesQuery('p1'), {wrapper: wrapper()});

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});
