import {act, renderHook} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {error: vi.fn(), dismiss: vi.fn()}}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useStrategyRead} from '@/hooks/search/useStrategyRead';
import {queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAllStrategyDrafts, patchStrategyDraft, strategySessionOf} from '@/stores/strategyDrafts';
import {serveStrategy, strategyRead, textStrategy} from '@/test/helpers/searchHarness';

beforeEach(() => {
  vi.useFakeTimers({shouldAdvanceTime: false});
});
afterEach(() => {
  clearAllStrategyDrafts();
  vi.useRealTimers();
});

/** Lets the requests under way be answered, without reaching the save delay. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await act(() => vi.advanceTimersByTimeAsync(1));
};

const newClient = () => new QueryClient({defaultOptions: {queries: {retry: false}}});

const wrapperOf = (client: QueryClient) =>
  function Wrapper({children}: {children: ReactNode}) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  };

async function read(client = newClient()) {
  const view = renderHook(() => useStrategyRead('p1', true), {wrapper: wrapperOf(client)});
  await settle();
  return view;
}

describe('useStrategyRead', () => {
  it('gives what the server holds', async () => {
    const api = serveStrategy(strategyRead());
    const {result} = await read();
    expect(result.current.page?.can_review).toBe(true);
    expect(result.current.loadError).toBeNull();
    expect(result.current.document).toEqual(api.stored?.document);
    expect(result.current.saved).toEqual(api.stored);
    expect(result.current.unsaved).toBe(false);
  });

  it('gives the draft another view left, unsaved until its save is answered', async () => {
    const api = serveStrategy(strategyRead());
    const client = newClient();
    const writer = renderHook(() => useStrategyDraft('p1', true, true), {wrapper: wrapperOf(client)});
    await settle();
    const answer = api.hold();
    act(() => {
      writer.result.current.edit(textStrategy('mine'));
    });
    writer.unmount();
    await settle();
    const {result} = await read(client);
    expect(api.puts).toHaveLength(1);
    expect(result.current.document).toEqual(textStrategy('mine'));
    expect(result.current.saved?.row_version).toBe(1);
    expect(result.current.unsaved).toBe(true);
    answer();
    await settle();
    expect(result.current.saved?.row_version).toBe(2);
    expect(result.current.unsaved).toBe(false);
  });

  it('an unmount sends nothing and drops nothing', async () => {
    const api = serveStrategy(strategyRead());
    patchStrategyDraft('p1', {local: {document: textStrategy('mine'), base: strategyRead()}});
    const left = strategySessionOf('p1');
    const view = await read();
    expect(view.result.current.unsaved).toBe(true);
    view.unmount();
    await settle();
    expect(api.puts).toHaveLength(0);
    expect(strategySessionOf('p1')).toBe(left);
  });

  it('an older read never wins', async () => {
    const api = serveStrategy(strategyRead(textStrategy('old'), 1));
    const client = newClient();
    client.setQueryData(screeningKeys.strategy('p1'), {
      strategy: strategyRead(textStrategy('new'), 3),
      concepts: [],
      keywords: [],
      can_review: true,
    });
    const {result} = await read(client);
    expect(api.gets).toBe(1);
    expect(result.current.saved?.row_version).toBe(3);
    expect(result.current.document).toEqual(textStrategy('new'));
  });

  it('opening the Search view reads again what the document already read', async () => {
    const api = serveStrategy(null);
    // The app's own defaults: an answer counts as fresh for minutes.
    const client = new QueryClient({defaultOptions: queryDefaultOptions});
    const {result, rerender} = renderHook(
      ({opened}) => ({line: useStrategyRead('p1', true), view: useStrategyDraft('p1', opened, opened)}),
      {wrapper: wrapperOf(client), initialProps: {opened: false}},
    );
    await settle();
    expect(result.current.line.page).toBeDefined();
    expect(result.current.line.document).toBeNull();
    // A colleague saves the first strategy meanwhile.
    api.stored = strategyRead(textStrategy('theirs'), 1);
    rerender({opened: true});
    await settle();
    expect(result.current.view.document).toEqual(textStrategy('theirs'));
    expect(result.current.line.document).toEqual(textStrategy('theirs'));
  });
});
