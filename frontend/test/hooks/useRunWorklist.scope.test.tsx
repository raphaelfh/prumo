import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const {ids} = vi.hoisted(() => ({ids: {included: ['a1', 'a3'] as string[], failIncluded: false}}));

vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: async () => ({
    ok: true,
    data: ['a1', 'a2', 'a3'].map((id) => ({
      id, title: `Title ${id}`, authors: [], publication_year: 2024, created_at: '2026-01-01T00:00:00Z',
    })),
  }),
}));
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: async (_p: string, scope: string) => {
    if (scope === 'included' && ids.failIncluded) return {ok: false, error: new Error('scope read failed')};
    const list = scope === 'included' ? ids.included : ['a1', 'a2', 'a3'];
    return {ok: true, data: {scope, ids: list, count: list.length, screening: 'configured', awaiting_full_text: 0}};
  },
}));

import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {useRunWorklist} from '@/hooks/runs/useRunLifecycleScreen';

function setup(search: string, articleId = 'a1') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/projects/p1/extraction/${articleId}${search}`]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(
    () => ({
      wl: useRunWorklist({
        kind: 'extraction',
        projectId: 'p1',
        articleId,
        articleRoute: (id) => `/projects/p1/extraction/${id}`,
      }),
      loc: useLocation(),
    }),
    {wrapper},
  );
}

beforeEach(() => {
  ids.included = ['a1', 'a3'];
  ids.failIncluded = false;
});

describe('useRunWorklist scope', () => {
  it('pages through the scoped list only', async () => {
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.wl.articles.map((a) => a.id)).toEqual(['a1', 'a3']));
  });

  it('next article skips a report outside the scope and keeps ?scope= in the URL', async () => {
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.wl.articles).toHaveLength(2));
    act(() => result.current.wl.goToNextArticle());
    expect(result.current.loc.pathname + result.current.loc.search).toBe('/projects/p1/extraction/a3?scope=included');
  });

  it('end of queue exits to the project tab and keeps an explicit scope', async () => {
    ids.included = ['a1'];
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.wl.articles).toHaveLength(1));
    expect(result.current.wl.exitRoute).toBe('/projects/p1?tab=extraction&scope=included');
  });

  it('without ?scope= the default rule applies and the URL gains no param', async () => {
    ids.included = [];
    const {result} = setup('');
    await waitFor(() => expect(result.current.wl.articles).toHaveLength(3));
    expect(result.current.wl.exitRoute).toBe('/projects/p1?tab=extraction');
  });

  it('an article outside the scope still resolves, with no pager, and next leaves to the project tab', async () => {
    const {result} = setup('?scope=included', 'a2');
    await waitFor(() => expect(result.current.wl.isLoading).toBe(false));
    expect(result.current.wl.articles.map((a) => a.id)).toEqual(['a1', 'a3']);
    expect(result.current.wl.currentArticle?.id).toBe('a2');
    act(() => result.current.wl.goToNextArticle());
    expect(result.current.loc.pathname + result.current.loc.search).toBe('/projects/p1?tab=extraction&scope=included');
  });

  it('a failed scope selection still resolves the open article from the whole project, with no pager and no error', async () => {
    ids.failIncluded = true;
    const {result} = setup('', 'a2');
    await waitFor(() => expect(result.current.wl.currentArticle?.id).toBe('a2'));
    expect(result.current.wl.error).toBeNull();
    expect(result.current.wl.articles).toEqual([]);
    expect(result.current.loc.pathname).toBe('/projects/p1/extraction/a2');
  });
});

describe('useRunWorklist with an edit that is not saved', () => {
  it('asks before the article changes, and stays', async () => {
    const {result} = setup('');
    await waitFor(() => expect(result.current.wl.articles).toHaveLength(2));
    act(() => useLeaveGuardStore.setState({pages: [{stays: () => false, confirmed: () => undefined, canSave: () => false, save: async () => 'failed', savesItself: () => false}]}));
    act(() => result.current.wl.goToArticle('a3'));
    expect(useLeaveGuardStore.getState().waiting?.to).toBe('/projects/p1/extraction/a3');
    act(() => useLeaveGuardStore.setState({waiting: null}));
    act(() => result.current.wl.exit());
    expect(useLeaveGuardStore.getState().waiting?.to).toBe('/projects/p1?tab=extraction');
    expect(result.current.loc.pathname).toBe('/projects/p1/extraction/a1');
    act(() => useLeaveGuardStore.setState({pages: [], waiting: null}));
  });
});
