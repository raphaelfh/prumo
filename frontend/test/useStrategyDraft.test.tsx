import {act, renderHook} from '@testing-library/react';
import {focusManager, onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {error: vi.fn(), dismiss: vi.fn()}}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {clearAllStartText} from '@/stores/protocolStartText';
import {clearAllStrategyDrafts, patchStrategyDraft, useStrategyDrafts} from '@/stores/strategyDrafts';
import {lostAnswer, serveStrategy, strategyRead, STRATEGY_URL, textStrategy} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({shouldAdvanceTime: false});
});
afterEach(() => {
  // Before the unmount, which would send what a test left unsaved into the next one.
  clearAllStrategyDrafts();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Lets the requests under way be answered, without reaching the save delay. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await tick(1);
};

/** `enabled: false` is a visit that stays on *Sources*; `visible: false` one that went there after the strategy. */
async function start(
  options: {read?: boolean; client?: QueryClient; projectId?: string; enabled?: boolean; visible?: boolean} = {},
) {
  const client = options.client ?? new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const enabled = options.enabled ?? true;
  const view = renderHook(() => useStrategyDraft(options.projectId ?? 'p1', enabled, options.visible ?? enabled), {
    wrapper: ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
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

const refused422 = () =>
  HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message: 'Too long'}}, {status: 422});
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

  it('an ordinary edit is not held, waiting or on its way', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    const answer = api.hold();
    await edit(textStrategy('mine'));
    expect(draft()).toMatchObject({state: 'waiting', unsaved: true, held: false});
    await tick(800);
    await settle();
    expect(draft()).toMatchObject({state: 'saving', unsaved: true, held: false});
    answer();
    await settle();
    expect(draft()).toMatchObject({state: 'saved', held: false});
  });

  it('after a failed save the draft is held until one succeeds, through further edits', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    api.next = {response: lostAnswer};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft()).toMatchObject({state: 'failed', held: true});
    const answer = api.hold();
    await edit(textStrategy('more'));
    expect(draft()).toMatchObject({state: 'waiting', held: true});
    await tick(800);
    await settle();
    expect(draft()).toMatchObject({state: 'saving', held: true});
    // Written during the save that works: an ordinary edit again.
    await edit(textStrategy('and more'));
    answer();
    await settle();
    expect(draft()).toMatchObject({state: 'waiting', held: false});
  });

  it('edited back to the saved one after a failure, the next edit is not held', async () => {
    const stored = textStrategy('stored');
    const api = serveStrategy(strategyRead(stored));
    const {edit, draft} = await start();
    api.next = {response: () => refused422()};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft().held).toBe(true);
    await edit(stored);
    expect(draft()).toMatchObject({unsaved: false, held: false});
    await edit(textStrategy('other'));
    expect(draft()).toMatchObject({unsaved: true, held: false});
  });

  it('a conflict and a text the server refuses hold the draft', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    act(() => draft().holdText(true));
    expect(draft().held).toBe(true);
    act(() => draft().holdText(false));
    expect(draft().held).toBe(false);
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(draft()).toMatchObject({state: 'conflict', held: true});
    act(() => takeTheirs(draft()));
    await settle();
    expect(draft().held).toBe(false);
  });

  it('a refused save of a draft since edited back to the saved one leaves nothing unsaved', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft} = await start();
    const stored = draft().saved!.document;
    const answer = api.hold();
    // As the route's own limit answers: without the envelope.
    api.next = {response: () => HttpResponse.json({error: 'Rate limit exceeded'}, {status: 429})};
    await edit(textStrategy('mine'));
    await tick(800);
    await settle();
    await edit(stored);
    await tick(800);
    answer();
    await settle();
    expect(api.puts).toHaveLength(1);
    expect(draft().state).toBe('saved');
    expect(draft().failure).toBeNull();
    expect(draft().unsaved).toBe(false);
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

  it('a 409 that brings a version with the same query text reads the searches list again', async () => {
    const api = serveStrategy(strategyRead());
    const {edit, draft, listReads} = await start();
    api.stored = strategyRead(textStrategy('asthma', {limits_note: 'theirs'}), 2);
    await edit(textStrategy('asthma', {known_articles: known}));
    await tick(800);
    await settle();
    expect(draft().state).toBe('conflict');
    expect(listReads()).toBe(1);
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

  it('edit says whether the draft took it', async () => {
    const api = serveStrategy(strategyRead());
    const {draft} = await start();
    const taken: boolean[] = [];
    act(() => void taken.push(draft().edit(textStrategy('mine'))));
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await tick(800);
    await settle();
    expect(draft().state).toBe('conflict');
    act(() => void taken.push(draft().edit(textStrategy('more'))));
    expect(taken).toEqual([true, false]);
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
  ])('back before the save sent on leaving answered (%s): the draft goes on, one save at a time', async (_, stored) => {
    const api = serveStrategy(stored);
    const first = await start();
    const answer = api.hold();
    await first.edit(textStrategy('first'));
    first.view.unmount();
    await settle();

    const second = await start({client: first.client});
    expect(query(second.draft().document)).toBe('first');
    await second.edit(textStrategy('second'));
    await tick(2000);
    await settle();
    expect(api.puts).toHaveLength(1);
    answer();
    await settle();
    expect(second.draft().conflict).toBeNull();
    expect(second.draft().state).toBe('saved');
    expect(api.puts.map((put) => put.document)).toMatchObject([{query_text: 'first'}, {query_text: 'second'}]);
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
  });

  it('a lost answer, a return and an edit before the first read has landed: no conflict with oneself', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    api.next = {response: lostAnswer, store: true};
    await first.edit(textStrategy('first'));
    first.view.unmount();
    await settle();

    const answer = api.hold();
    const second = await start({client: first.client});
    expect(query(second.draft().document)).toBe('first');
    expect(second.draft().state).toBe('failed');
    await second.edit(textStrategy('second'));
    await tick(800);
    answer();
    await settle();
    expect(second.draft().conflict).toBeNull();
    expect(second.draft().state).toBe('saved');
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
  });

  const conflicted = async (first: Awaited<ReturnType<typeof start>>, api: ReturnType<typeof serveStrategy>) => {
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await first.edit(textStrategy('mine'));
    await tick(800);
    await settle();
    expect(first.draft().state).toBe('conflict');
  };

  it('a conflict left unanswered is said, and waits for the return', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    await conflicted(first, api);
    first.view.unmount();
    await settle();
    expect(toast.error).toHaveBeenCalledTimes(1);

    const second = await start({client: first.client});
    expect(second.draft().state).toBe('conflict');
    expect(second.draft().conflict).toMatchObject({current: {row_version: 2}, yourQueryText: 'mine'});
    expect(api.puts).toHaveLength(1);
    act(() => takeTheirs(second.draft()));
    expect(query(second.draft().document)).toBe('theirs');
    expect(second.draft().unsaved).toBe(false);
  });

  /** A save fails as the section is left, and the message says so. */
  const leftUnsaved = async (api: ReturnType<typeof serveStrategy>) => {
    const first = await start();
    api.next = {response: lostAnswer};
    await first.edit(textStrategy('mine'));
    first.view.unmount();
    await settle();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const {id} = vi.mocked(toast.error).mock.calls[0][1] ?? {};
    expect(id).toBeDefined();
    vi.mocked(toast.dismiss).mockClear();
    return {client: first.client, id};
  };

  it('the not-saved message goes once a later save succeeds, with the strategy off screen', async () => {
    const api = serveStrategy(strategyRead());
    const {client, id} = await leftUnsaved(api);
    const sources = await start({client, visible: false});
    expect(toast.dismiss).not.toHaveBeenCalled();
    sources.view.unmount();
    await settle();
    expect(api.stored?.document).toMatchObject({query_text: 'mine'});
    expect(toast.dismiss).toHaveBeenCalledWith(id);
  });

  it('the not-saved message goes once the draft is discarded', async () => {
    const api = serveStrategy(strategyRead());
    const {client, id} = await leftUnsaved(api);
    const sources = await start({client, visible: false});
    act(() => sources.draft().abandon());
    sources.view.unmount();
    await settle();
    expect(api.puts).toHaveLength(1);
    expect(toast.dismiss).toHaveBeenCalledWith(id);
  });

  it('leaving without saving discards the kept conflict and draft', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    await conflicted(first, api);
    act(() => first.draft().abandon());
    first.view.unmount();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    const second = await start({client: first.client});
    expect(query(second.draft().document)).toBe('theirs');
    expect(second.draft().unsaved).toBe(false);
    expect(api.puts).toHaveLength(1);
  });

  it('a draft discarded during its save meets no conflict with that save later', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    const answer = api.hold();
    api.next = {response: lostAnswer, store: true};
    await first.edit(textStrategy('dropped'));
    await tick(800);
    act(() => first.draft().abandon());
    first.view.unmount();
    const second = await start({client: first.client});
    expect(query(second.draft().document)).toBe('asthma');
    await second.edit(textStrategy('second'));
    answer();
    await settle();
    await tick(800);
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(second.draft().state).toBe('saved');
    expect(api.stored?.document).toMatchObject({query_text: 'second'});
  });

  it('start over is not remembered: the saved strategy is there on return', async () => {
    serveStrategy(strategyRead());
    const first = await start();
    act(() => first.draft().startOver());
    first.view.unmount();
    const second = await start({client: first.client});
    expect(query(second.draft().document)).toBe('asthma');
  });

  it('two projects never mix', async () => {
    const one = serveStrategy(strategyRead(), {projectId: 'p1'});
    const two = serveStrategy(strategyRead(textStrategy('sepsis')), {projectId: 'p2'});
    const first = await start();
    one.next = {response: lostAnswer};
    await first.edit(textStrategy('mine'));
    first.view.unmount();
    await settle();

    const other = await start({client: first.client, projectId: 'p2'});
    expect(query(other.draft().document)).toBe('sepsis');
    expect(other.draft().unsaved).toBe(false);
    other.view.unmount();
    await settle();
    expect(two.puts).toHaveLength(0);

    const back = await start({client: first.client});
    expect(query(back.draft().document)).toBe('mine');
    expect(back.draft().unsaved).toBe(true);
  });

  it('sign-out leaves nothing: not the draft, its toast, or the answer of a save under way', async () => {
    const api = serveStrategy(strategyRead());
    const first = await start();
    api.next = {response: lostAnswer};
    await first.edit(textStrategy('mine'));
    first.view.unmount();
    await settle();
    const {id} = vi.mocked(toast.error).mock.calls[0][1] ?? {};
    expect(id).toBeDefined();

    const second = await start({client: first.client});
    const answer = api.hold();
    api.next = {response: lostAnswer};
    await second.edit(textStrategy('mine too'));
    await tick(800);
    vi.mocked(toast.dismiss).mockClear();
    vi.mocked(toast.error).mockClear();
    // As `AuthContext` does it, in this order, before anything unmounts.
    act(() => {
      first.client.clear();
      clearAllStartText();
      clearAllStrategyDrafts();
    });
    expect(toast.dismiss).toHaveBeenCalledWith(id);
    act(() => second.draft().abandon());
    second.view.unmount();
    answer();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(api.puts).toHaveLength(2);
    expect(useStrategyDrafts.getState()).toEqual({});

    const next = await start({client: first.client});
    expect(query(next.draft().document)).toBe('asthma');
    expect(next.draft().unsaved).toBe(false);
  });

  const blocks = {
    version: 1,
    mode: 'blocks',
    concepts: [{id: 'c1', name: 'Mine', element: null, terms: []}],
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  } as StrategyDocument;

  it.each([
    ['a 409', 'text', textStrategy('mine'), () => null, 'Your last strategy changes were not saved', 'This strategy was changed elsewhere.'],
    ['a 409', 'blocks', blocks, () => null, 'Your last strategy changes were not saved', 'This strategy was changed elsewhere.'],
    ['a 500', 'text', textStrategy('mine'), lostAnswer, 'Your last strategy changes may not be saved', 'No answer came back.'],
    [
      'a 429',
      'blocks',
      blocks,
      () => HttpResponse.json({ok: false}, {status: 429}),
      'Your last strategy changes were not saved',
      'Too many requests. Try again in a minute.',
    ],
  ])('a save sent on leaving that ends in %s (%s) is said, and leads to what is kept', async (_, __, mine, response, title, reason) => {
    const api = serveStrategy(strategyRead());
    const {client, edit, view} = await start();
    const answered = response();
    if (answered) api.next = {response: () => answered};
    else api.stored = strategyRead(textStrategy('theirs'), 2);
    await edit(mine);
    // The hook goes, the app stays: only the page is left.
    view.unmount();
    await settle();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [shown, options] = vi.mocked(toast.error).mock.calls[0];
    expect(shown).toBe(title);
    expect(options).toMatchObject({description: reason, duration: Infinity, action: {label: 'Open strategy'}});

    vi.mocked(toast.dismiss).mockClear();
    const back = await start({client});
    expect(back.draft().document).toEqual(mine);
    expect(back.draft().unsaved).toBe(true);
    expect(toast.dismiss).toHaveBeenCalledWith(options?.id);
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

  it('replace saves like an edit and restarts the editors', async () => {
    const api = serveStrategy(strategyRead());
    const {draft} = await start();
    const {revision} = draft();
    act(() => void expect(draft().replace(textStrategy('from the protocol'))).toBe(true));
    expect(draft().revision).toBe(revision + 1);
    expect(draft().state).toBe('waiting');
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await tick(800);
    await settle();
    expect(api.puts).toMatchObject([{row_version: 1, document: {query_text: 'from the protocol'}}]);
    expect(draft().state).toBe('conflict');
    act(() => void expect(draft().replace(textStrategy('again'))).toBe(false));
    expect(draft().revision).toBe(revision + 1);
  });

  it('never opened, it neither sends nor drops on unmount', async () => {
    const api = serveStrategy(strategyRead());
    patchStrategyDraft('p1', {local: {document: textStrategy('mine'), base: strategyRead()}});
    const left = useStrategyDrafts.getState().p1;
    const {view} = await start({enabled: false});
    view.unmount();
    await settle();
    expect(api.puts).toHaveLength(0);
    expect(useStrategyDrafts.getState().p1).toBe(left);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
