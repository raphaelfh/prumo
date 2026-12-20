import {renderHook, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, expectTypeOf, it, vi} from 'vitest';

const fetchProjectArticles = vi.fn();
vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: (...args: unknown[]) => fetchProjectArticles(...args),
}));

const fetchArticleScope = vi.fn();
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: (...args: unknown[]) => fetchArticleScope(...args),
}));

import {useProjectArticlesQuery, useProjectWorklist} from '@/hooks/shared/useProjectArticlesQuery';

// The app's default freshness window (frontend/App.tsx): a cached list inside it
// is fresh, so only refetchOnMount can make a remount fetch again.
const APP_STALE_TIME_MS = 5 * 60 * 1000;
const ARTICLES = [{id: 'a1', title: 'First'}];
const ROWS = [
  {id: 'a1', title: 'One'},
  {id: 'a2', title: 'Two'},
  {id: 'a3', title: 'Three'},
];

function setup() {
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false, staleTime: APP_STALE_TIME_MS}},
  });
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {wrapper};
}

const scopeRead = (ids: string[], scope = 'all') => ({
  ok: true,
  data: {scope, ids, count: ids.length, screening: 'configured', awaiting_full_text: 0},
});

describe('useProjectArticlesQuery', () => {
  beforeEach(() => {
    fetchProjectArticles.mockReset();
    fetchProjectArticles.mockResolvedValue({ok: true, data: ARTICLES});
    fetchArticleScope.mockReset();
    fetchArticleScope.mockResolvedValue(scopeRead(['a1']));
  });

  it('refetches the article list when it remounts with fresh cached data', async () => {
    const {wrapper} = setup();
    const first = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    await waitFor(() => expect(first.result.current.data).toEqual(ARTICLES));
    first.unmount();
    expect(fetchProjectArticles).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    // Precondition: the remount is served from a FRESH cache entry, so the
    // app's staleTime alone would not fetch (no article writer invalidates it).
    expect(second.result.current.data).toEqual(ARTICLES);
    await waitFor(() => expect(fetchProjectArticles).toHaveBeenCalledTimes(2));
  });

  it('intersects the rows with the scope ids, in row order', async () => {
    fetchProjectArticles.mockResolvedValue({ok: true, data: ROWS});
    fetchArticleScope.mockResolvedValue(scopeRead(['a3', 'a1'], 'included'));
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'included'), {wrapper});
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.map((a) => a.id)).toEqual(['a1', 'a3']);
    expect(fetchArticleScope).toHaveBeenCalledWith('p1', 'included');
  });

  it('excludes a removed duplicate under all', async () => {
    fetchProjectArticles.mockResolvedValue({ok: true, data: [...ROWS, {id: 'dup', title: 'Dup'}]});
    fetchArticleScope.mockResolvedValue(scopeRead(['a1', 'a2', 'a3']));
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
  });

  it('with scope null requests no scope read, still loads the rows and keeps data undefined', async () => {
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', null), {wrapper});
    await waitFor(() => expect(fetchProjectArticles).toHaveBeenCalledTimes(1));
    expect(fetchArticleScope).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(true);
  });

  it('reports a failed scope read as an error', async () => {
    const error = {message: 'scope down'};
    fetchArticleScope.mockResolvedValue({ok: false, error});
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBe(error);
    expect(result.current.data).toBeUndefined();
  });

  it('refetch re-reads both the rows and the scope', async () => {
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.data).toBeDefined());
    await result.current.refetch();
    expect(fetchProjectArticles.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fetchArticleScope.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('throws the service error so the query reports it', async () => {
    const error = {message: 'permission denied'};
    fetchProjectArticles.mockResolvedValue({ok: false, error});
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBe(error);
  });

  it('does not fetch while disabled', async () => {
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectArticlesQuery('p1', 'all', {enabled: false}), {wrapper});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.isPending).toBe(true);
    expect(fetchProjectArticles).not.toHaveBeenCalled();
    expect(fetchArticleScope).not.toHaveBeenCalled();
  });
});

// The one worklist reader shared by both run screens and the QA tab.
describe('useProjectWorklist', () => {
  beforeEach(() => {
    fetchProjectArticles.mockReset();
    fetchArticleScope.mockReset();
    fetchArticleScope.mockResolvedValue(scopeRead(['a1']));
  });

  // The title survives at RUNTIME whatever the declared type says, so the
  // behavioural cases below cannot see a type defect on their own —
  // `RunHeader.Worklist` needs `{ id, title }[]`, and `npm run typecheck` (not
  // vitest, which never typechecks) is the gate that runs this assertion.
  it('exposes a worklist item type that carries the title', () => {
    expectTypeOf<ReturnType<typeof useProjectWorklist>['worklist'][number]>().toEqualTypeOf<{
      id: string;
      title: string;
    }>();
  });

  it('carries the article title through, not just the id', async () => {
    fetchProjectArticles.mockResolvedValue({
      ok: true,
      data: [{id: 'a1', title: 'First'}, {id: 'a2', title: 'Second'}],
    });
    fetchArticleScope.mockResolvedValue(scopeRead(['a1', 'a2']));
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectWorklist('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.worklist).toHaveLength(2));
    expect(result.current.worklist[0]).toEqual({id: 'a1', title: 'First'});
  });

  // `articles.title` is nullable in the schema, so the pager and the palette
  // would otherwise have a blank row to click on.
  it('names an untitled article instead of carrying a null title', async () => {
    fetchProjectArticles.mockResolvedValue({
      ok: true,
      data: [{id: 'a1', title: null}, {id: 'a2', title: 'Second'}],
    });
    fetchArticleScope.mockResolvedValue(scopeRead(['a1', 'a2']));
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectWorklist('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.worklist).toHaveLength(2));
    expect(result.current.worklist[0]).toEqual({id: 'a1', title: 'Untitled article'});
  });

  it('resolves to an empty list on a failed read and exposes the error', async () => {
    const error = {message: 'boom'};
    fetchProjectArticles.mockResolvedValue({ok: false, error});
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectWorklist('p1', 'all'), {wrapper});
    await waitFor(() => expect(result.current.error).toBe(error));
    expect(result.current.worklist).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('is idle, not loading, without a project id', async () => {
    const {wrapper} = setup();
    const {result} = renderHook(() => useProjectWorklist(undefined, null), {wrapper});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.worklist).toEqual([]);
    expect(fetchProjectArticles).not.toHaveBeenCalled();
    expect(fetchArticleScope).not.toHaveBeenCalled();
  });

  // A screen whose bootstrap reads the list treats `error` as "no list": a
  // failed background refetch keeps the rows it already has and is no error.
  it('keeps the list and reports no error when a refetch fails', async () => {
    fetchProjectArticles.mockResolvedValue({ok: true, data: [{id: 'a1', title: 'First'}]});
    const {wrapper} = setup();
    const {result} = renderHook(
      () => ({worklist: useProjectWorklist('p1', 'all'), query: useProjectArticlesQuery('p1', 'all')}),
      {wrapper},
    );
    await waitFor(() => expect(result.current.worklist.worklist).toHaveLength(1));

    fetchProjectArticles.mockResolvedValue({ok: false, error: {message: 'boom'}});
    await result.current.query.refetch();
    // Precondition: the refetch really failed.
    await waitFor(() => expect(result.current.query.isError).toBe(true));

    expect(result.current.worklist.error).toBeNull();
    expect(result.current.worklist.worklist).toEqual([{id: 'a1', title: 'First'}]);
  });
});
