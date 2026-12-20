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

const read = (scope: string, ids: string[], externalSelected: number, screening = 'configured') => ({
  ok: true, data: {scope, ids, count: ids.length, screening, awaiting_full_text: 0, external_selected: externalSelected},
});

/** Every scope answers; `external` answers with `externalIds`. */
function serve({external = 0, externalIds = [] as string[], screening = 'configured'} = {}) {
  fetchArticleScope.mockImplementation(async (_p: string, scope: string) => {
    if (scope === 'external') return read('external', externalIds, external, screening);
    return read(scope, scope === 'included' ? ['a1', 'a2'] : ['a1', 'a2', 'a3'], external, screening);
  });
}

function setup(search = '') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/p${search}`]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => ({sel: useScopeSelection('p1'), loc: useLocation()}), {wrapper});
}

const externalCalls = () => fetchArticleScope.mock.calls.filter(([, scope]) => scope === 'external');

beforeEach(() => fetchArticleScope.mockReset());

describe('useScopeSelection with an external selection', () => {
  it('uses the external scope when it is requested and the project has a selection', async () => {
    serve({external: 2, externalIds: ['x', 'y']});
    const {result} = setup('?scope=external');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'external', count: 2, externalSelected: 2}));
  });

  it('falls back to the default when external is requested but nothing is selected', async () => {
    serve({external: 0});
    const {result} = setup('?scope=external');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', externalSelected: 0}));
    expect(externalCalls()).toHaveLength(0);
  });

  it('never asks for the external read unless it is the effective scope', async () => {
    serve({external: 3, externalIds: ['x']});
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', externalSelected: 3}));
    expect(externalCalls()).toHaveLength(0);
  });

  it('stays loading until the included read says whether the selection exists', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) => {
      await gate;
      return scope === 'external' ? read('external', ['x', 'y'], 2) : read(scope, ['a1'], 2);
    });
    const {result} = setup('?scope=external');
    expect(result.current.sel.status).toBe('loading');
    expect(externalCalls()).toHaveLength(0);
    release();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'external'}));
  });

  it('keeps ?scope=all above an external selection', async () => {
    serve({external: 2, externalIds: ['x']});
    const {result} = setup('?scope=all');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', externalSelected: 2}));
  });

  it('keeps an explicit external request even when screening is unconfigured', async () => {
    serve({external: 2, externalIds: ['x', 'y'], screening: 'unconfigured'});
    const {result} = setup('?scope=external');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'external', count: 2, unconfigured: true}));
  });

  it('an external selection that is all overlap is ready with zero ids, not a fallback', async () => {
    serve({external: 2, externalIds: []});
    const {result} = setup('?scope=external');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'external', count: 0, externalSelected: 2}));
  });

  it('switches to external through setScope and writes ?scope=external', async () => {
    serve({external: 2, externalIds: ['x', 'y']});
    const {result} = setup();
    await waitFor(() => expect(result.current.sel.status).toBe('ready'));
    act(() => { if (result.current.sel.status === 'ready') result.current.sel.setScope('external'); });
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'external', count: 2}));
    expect(result.current.loc.search).toBe('?scope=external');
  });

  it('a failed external read is an error that offers Show all', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'external' ? {ok: false, error: new Error('boom')} : read(scope, ['a1'], 2));
    const {result} = setup('?scope=external');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'error', canShowAll: true, forbidden: false}));
  });
});
