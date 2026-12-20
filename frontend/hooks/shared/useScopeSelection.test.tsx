import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const fetchArticleScope = vi.fn();
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: (...args: unknown[]) => fetchArticleScope(...args),
}));

import {useScopeSelection} from '@/hooks/shared/useScopeSelection';

const read = (scope: string, ids: string[], screening = 'configured', awaiting = 0) => ({
  ok: true, data: {scope, ids, count: ids.length, screening, awaiting_full_text: awaiting},
});

function setup(search = '') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/p${search}`]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => ({sel: useScopeSelection('p1'), loc: useLocation()}), {wrapper});
}

beforeEach(() => {
  fetchArticleScope.mockReset();
  fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
    scope === 'included' ? read('included', ['a1', 'a2']) : read('all', ['a1', 'a2', 'a3']));
});

describe('useScopeSelection', () => {
  it('is loading until the included read resolves', async () => {
    const {result} = setup();
    expect(result.current.sel.status).toBe('loading');
    await waitFor(() => expect(result.current.sel.status).toBe('ready'));
  });

  it('defaults to included when the resolver returns at least one id', async () => {
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', count: 2}));
  });

  it('defaults to all when the included set is empty', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? read('included', [], 'configured', 3) : read('all', ['a1', 'a2', 'a3']));
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', count: 3, awaitingFullText: 3}));
  });

  it('stays on an explicitly requested empty included set', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) => read(scope, [], 'configured', 2));
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', count: 0, awaitingFullText: 2}));
  });

  it('resolves to all, flagged, when screening is unconfigured, even if included is requested', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? read('included', [], 'unconfigured') : read('all', ['a1']));
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', unconfigured: true}));
  });

  it.each(['?scope=external', '?scope=bogus', '?scope='])('falls back to the default for %s with no error', async (search) => {
    const {result} = setup(search);
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included'}));
  });

  it('setScope writes ?scope= with replace and keeps other params', async () => {
    const {result} = setup('?tab=extraction');
    await waitFor(() => expect(result.current.sel.status).toBe('ready'));
    act(() => { if (result.current.sel.status === 'ready') result.current.sel.setScope('all'); });
    await waitFor(() => expect(result.current.loc.search).toBe('?tab=extraction&scope=all'));
  });

  it('a failed included read is an error whose showAll selects all', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? {ok: false, error: new Error('boom')} : read('all', ['a1']));
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'error', canShowAll: true, forbidden: false}));
    act(() => { if (result.current.sel.status === 'error') result.current.sel.showAll(); });
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all'}));
  });

  it('a 403 is an error that offers no Show all', async () => {
    fetchArticleScope.mockResolvedValue({ok: false, error: Object.assign(new Error('no'), {status: 403})});
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'error', forbidden: true, canShowAll: false}));
  });

  it('?scope=all ignores a failed included read', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? {ok: false, error: new Error('boom')} : read('all', ['a1', 'a2']));
    const {result} = setup('?scope=all');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', count: 2}));
  });
});
