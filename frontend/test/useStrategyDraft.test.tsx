import {act, renderHook} from '@testing-library/react';
import {focusManager, onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {lostAnswer, serveStrategy, strategyRead, STRATEGY_URL, textStrategy} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({shouldAdvanceTime: false});
});
afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Lets the requests under way be answered, without reaching the save delay. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await tick(1);
};

async function start(options: {read?: boolean; client?: QueryClient} = {}) {
  const client = options.client ?? new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const view = renderHook(() => useStrategyDraft('p1', true), {
    wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  if (options.read !== false) await settle();
  return {
    client,
    view,
    draft: () => view.result.current,
    edit: async (next: StrategyDocument) => {
      act(() => view.result.current.edit(next));
      await settle();
    },
    /** How often the searches list was told to read again. */
    listReads: () =>
      invalidated.mock.calls.filter(
        ([filters]) => String(filters?.queryKey) === String(screeningKeys.searches('p1')),
      ).length,
    refocus: async () => {
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await settle();
    },
  };
}

const query = (document: StrategyDocument | null) => (document?.mode === 'text' ? document.query_text : null);
/** The React lint rules read a call named `use...` as a hook. */
const takeTheirs = ({useTheirs: take}: ReturnType<typeof useStrategyDraft>) => take();
const known = [{kind: 'pmid' as const, value: '1'}];

describe('useStrategyDraft', () => {
  it('ten quick edits make one save, 800 ms after the last', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    for (let i = 0; i < 10; i += 1) await edit(textStrategy(`q${i}`));
    expect(draft().state).toBe('waiting');
    await tick(700);
    expect(api.puts).toHaveLength(0);
    await tick(100);
    await settle();
    expect(api.puts).toHaveLength(1);
    expect(api.puts[0]).toMatchObject({row_version: 1, document: {query_text: 'q9'}});
    expect(draft().state).toBe('saved');
    expect(draft().unsaved).toBe(false);
  });

  it('an edit during a save is saved next, with the new version', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    const answer = api.hold();
    await edit(textStrategy('first'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('saving');
    await edit(textStrategy('second'));
    await tick(2000);
    await settle();
    expect(api.puts).toHaveLength(1);
    answer();
    await settle();
    expect(api.puts.map((put) => put.row_version)).toEqual([1, 2]);
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
    expect(draft().state).toBe('saved');
  });

  it('a refetch does not replace an unsaved edit', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft, refocus} = await start();
    await edit(textStrategy('mine'));
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await refocus();
    expect(query(draft().document)).toBe('mine');
    expect(draft().saved?.row_version).toBe(1);
  });

  it('a newer version arrives while nothing is unsaved: it is shown', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft, refocus} = await start();
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    api.stored = strategyRead(textStrategy('theirs'), 3);
    await refocus();
    expect(query(draft().document)).toBe('theirs');
    expect(draft().saved?.row_version).toBe(3);
  });

  it('a failed save keeps the edit and offers a retry', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.next = {response: lostAnswer};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('failed');
    expect(draft().unsaved).toBe(true);
    expect(query(draft().document)).toBe('mine');
    act(() => draft().retry());
    await settle();
    expect(draft().state).toBe('saved');
    expect(api.stored?.document).toMatchObject({query_text: 'mine'});
  });

  it('after a conflict nothing is saved until the person chooses', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('conflict');
    expect(draft().unsaved).toBe(true);
    expect(draft().conflict).toMatchObject({current: {row_version: 2}, yourQueryText: 'mine'});
    await edit(textStrategy('typed over'));
    await tick(5000);
    await settle();
    expect(api.puts).toHaveLength(1);
    expect(query(draft().document)).toBe('mine');
  });

  it('useTheirs shows the other version and saves on top of it', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    act(() => takeTheirs(draft()));
    await settle();
    expect(query(draft().document)).toBe('theirs');
    expect(draft().state).toBe('saved');
    expect(draft().unsaved).toBe(false);
    await edit(textStrategy('theirs and more'));
    await tick(800);
    await settle();
    expect(api.puts[1]).toMatchObject({row_version: 2});
  });

  it('a save that changes the query text reads the searches list again', async () => {
    serveStrategy(null);
    const {edit, listReads} = await start();
    await edit(textStrategy('asthma'));
    await tick(800);
    await settle();
    expect(listReads()).toBe(1);
  });

  it('a save that leaves the query text as it was does not', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, listReads} = await start();
    await edit(textStrategy('asthma', {known_articles: known}));
    await tick(800);
    await settle();
    expect(api.puts).toHaveLength(1);
    expect(listReads()).toBe(0);
  });

  it('a conflict reads the searches list again, and so does useTheirs', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft, listReads} = await start();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(textStrategy('asthma', {known_articles: known}));
    await tick(800);
    await settle();
    expect(listReads()).toBe(1);
    act(() => takeTheirs(draft()));
    expect(listReads()).toBe(2);
  });

  it('a save never reads the strategy again', async () => {
    const api = serveStrategy(strategyRead());
    const {edit} = await start();
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(api.gets).toBe(1);
  });

  it('a lost answer and a further edit show no conflict', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.next = {response: lostAnswer, store: true};
    await edit(textStrategy('D1'));
    await tick(800);
    await settle();
    await edit(textStrategy('D2'));
    await tick(800);
    await settle();
    expect(api.puts.map((put) => put.row_version)).toEqual([1, 1, 2]);
    expect(api.stored?.document).toMatchObject({query_text: 'D2'});
    expect(draft().state).toBe('saved');
    expect(draft().conflict).toBeNull();
  });

  it("the server's order of keys and trimmed spaces do not hide our own document", async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.next = {response: lostAnswer, store: true};
    await edit(textStrategy('D1', {limits_note: ' note '}));
    await tick(800);
    await settle();
    const stored = {reused: [], known_articles: [], limits_note: 'note', query_text: 'D1', mode: 'text', version: 1};
    api.stored = strategyRead(stored as unknown as StrategyDocument, 2);
    await edit(textStrategy('D2'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('saved');
    expect(api.stored?.document).toMatchObject({query_text: 'D2'});
  });

  it("after a lost answer another person's version is still a conflict", async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.next = {response: lostAnswer, store: true};
    await edit(textStrategy('D1'));
    await tick(800);
    await settle();
    api.stored = strategyRead(textStrategy('theirs'), 3);
    await edit(textStrategy('D2'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('conflict');
  });

  it('a 409 without details.current reads the strategy again and does not crash', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.stored = null;
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(api.gets).toBe(2);
    expect(draft().state).toBe('failed');
    expect(draft().saved).toBeNull();
    expect(query(draft().document)).toBe('mine');
    act(() => draft().retry());
    await settle();
    expect(api.puts[1]).toMatchObject({row_version: null});
    expect(draft().state).toBe('saved');
  });

  it('an older read that lands after a save is dropped', async () => {
    serveStrategy(strategyRead());
    const {edit, draft, refocus} = await start();
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    // A read answered by a server that had not seen the save yet.
    server.use(
      http.get(STRATEGY_URL, async () => {
        await gate;
        return HttpResponse.json({
          ok: true,
          data: {strategy: strategyRead(), concepts: [], keywords: [], can_review: true},
        });
      }),
    );
    await refocus();
    answer();
    await settle();
    expect(query(draft().document)).toBe('mine');
    expect(draft().saved?.row_version).toBe(2);
  });

  it('a read that started before a save is cancelled', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, client, refocus} = await start();
    const cancelled = vi.spyOn(client, 'cancelQueries');
    const answer = api.hold();
    await refocus();
    expect(api.gets).toBe(2);
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(cancelled).toHaveBeenCalledWith({queryKey: screeningKeys.strategy('p1')});
    expect(client.getQueryState(screeningKeys.strategy('p1'))?.fetchStatus).toBe('idle');
    answer();
    await settle();
    expect(api.stored?.row_version).toBe(2);
  });

  it('a text the server refuses is not sent, and the known articles changed beside it are', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    act(() => draft().holdText(true));
    expect(draft().unsaved).toBe(true);
    await edit(textStrategy('asthma', {known_articles: known}));
    await tick(800);
    await settle();
    expect(api.puts[0].document).toMatchObject({query_text: 'asthma', known_articles: known});
    expect(draft().unsaved).toBe(true);
    act(() => draft().holdText(false));
    expect(draft().unsaved).toBe(false);
  });

  it('an answer does not take the space just typed', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    await edit(textStrategy('asthma', {limits_note: 'adults '}));
    await tick(800);
    await settle();
    expect(api.puts[0].document).toMatchObject({limits_note: 'adults'});
    expect(draft().document).toMatchObject({limits_note: 'adults '});
    expect(draft().state).toBe('saved');
  });

  it('an edit before the read answered does nothing', async () => {
    const api = serveStrategy(strategyRead());
    const answer = api.hold();
    const {edit, draft} = await start({read: false});
    await edit(textStrategy('early'));
    await tick(2000);
    answer();
    await settle();
    expect(api.puts).toHaveLength(0);
    expect(query(draft().document)).toBe('asthma');
  });

  it('start over sends nothing until the next edit, which replaces the saved one', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    await edit(textStrategy('pending'));
    act(() => draft().startOver());
    await tick(2000);
    await settle();
    expect(api.puts).toHaveLength(0);
    expect(draft().document).toBeNull();
    expect(draft().saved?.row_version).toBe(1);
    expect(draft().unsaved).toBe(false);
    await edit(textStrategy('new'));
    await tick(800);
    await settle();
    expect(api.puts[0]).toMatchObject({row_version: 1});
  });

  it('leaving the section sends a waiting draft at once, after the save under way', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, view} = await start();
    const answer = api.hold();
    await edit(textStrategy('first'));
    await tick(800);
    await settle();
    await edit(textStrategy('second'));
    view.unmount();
    answer();
    await settle();
    expect(api.puts.map((put) => put.row_version)).toEqual([1, 2]);
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
  });

  it('offline, a save ends as a lost answer and offers a retry', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    act(() => onlineManager.setOnline(false));
    api.next = {response: () => HttpResponse.error()};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft().state).toBe('failed');
    expect(draft().sentOnLeave).toBe(false);
    act(() => draft().retry());
    await settle();
    expect(draft().state).toBe('saved');
  });

  it.each([
    ['nothing stored', null],
    ['a stored strategy', strategyRead()],
  ])('back before the save sent on leaving answered (%s): no conflict with oneself', async (_, stored) => {
    const api = serveStrategy(stored);
    const first = await start();
    const answer = api.hold();
    await first.edit(textStrategy('first'));
    first.view.unmount();
    await settle();

    const second = await start({client: first.client});
    expect(second.draft().page).toBeUndefined();
    expect(second.draft().loadFailed).toBe(false);
    await second.edit(textStrategy('too early'));
    answer();
    await settle();
    expect(query(second.draft().document)).toBe('first');
    await second.edit(textStrategy('second'));
    await tick(800);
    await settle();
    expect(second.draft().conflict).toBeNull();
    expect(second.draft().state).toBe('saved');
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
    expect(api.puts.map((put) => put.document)).toMatchObject([{query_text: 'first'}, {query_text: 'second'}]);
  });

  it('back before a save whose answer is lost: what the server stored is read before editing', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    const answer = api.hold();
    api.next = {response: lostAnswer, store: true};
    await first.edit(textStrategy('first'));
    first.view.unmount();
    await settle();
    const second = await start({client: first.client});
    answer();
    await settle();
    expect(query(second.draft().document)).toBe('first');
    await second.edit(textStrategy('second'));
    await tick(800);
    await settle();
    expect(second.draft().conflict).toBeNull();
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
  });

  it.each([
    ['a 409', () => null, 'Your last strategy changes were not saved', 'Someone else changed this strategy.'],
    ['a 500', lostAnswer, 'Your last strategy changes may not be saved', 'No answer came back.'],
    [
      'a 429',
      () => HttpResponse.json({ok: false}, {status: 429}),
      'Your last strategy changes were not saved',
      'Too many requests. Try again in a minute.',
    ],
  ])('a save sent on leaving that ends in %s is said, with the text to copy', async (_, response, title, reason) => {
    const api = serveStrategy(strategyRead());
    const {edit, view} = await start();
    const answered = response();
    if (answered) api.next = {response: () => answered};
    else api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(textStrategy('mine'));
    view.unmount();
    await settle();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [shown, options] = vi.mocked(toast.error).mock.calls[0];
    expect(shown).toBe(title);
    expect(options).toMatchObject({description: reason, duration: Infinity, action: {label: 'Copy mine'}});
    const write = vi.fn(async () => {});
    vi.stubGlobal('navigator', {clipboard: {writeText: write}});
    const action = options?.action as unknown as {onClick: (event: {preventDefault: () => void}) => void};
    action.onClick({preventDefault: vi.fn()});
    await settle();
    expect(write).toHaveBeenCalledWith('mine');
    expect(toast.success).toHaveBeenCalledWith('Copied');
    vi.unstubAllGlobals();
  });

  it('a save that fails while the person is there, or succeeds after they left, says nothing', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, view} = await start();
    api.next = {response: lostAnswer};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    view.unmount();
    await settle();
    expect(api.puts).toHaveLength(2);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
