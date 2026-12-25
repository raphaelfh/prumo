/** The draft's read and what follows from it: polling, the protocol refreshed, the text given back. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {useProtocolDocument} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {DRAFT_POLL_MS, useProtocolDraft, useStartDraft} from '@/hooks/protocol/useProtocolDraft';
import {runsKeys} from '@/hooks/runs/types';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {screeningKeys} from '@/lib/query-keys/screening';
import {
  adoptDraftOwner,
  clearAllStartText,
  clearStartText,
  keepStartText,
  kindFor,
  requestIdOf,
  settleDrafts,
  startTextOf,
  useDismissedDrafts,
} from '@/stores/protocolStartText';
import {aDraft, draftState, previousDraftState, serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

function client() {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return {queryClient, wrapper};
}

/** The state read shows my draft `id`, which gave nothing, with its text. */
const giveBack = (id: string, input_text: string) =>
  settleDrafts('p1', draftState({draft: aDraft({id, status: 'failed', error_code: 'TIMEOUT', input_text})}));

beforeEach(() => clearAllStartText());
afterEach(() => vi.useRealTimers());

describe('useProtocolDraft', () => {
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('polls every two seconds only while a draft runs, also after a failed poll', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const fake = serveDraft({draft: aDraft()});
    const {wrapper} = client();
    // Read in the render, so a failed poll draws again.
    const hook = renderHook(
      () => {
        const {data, isError} = useProtocolDraft('p1', true);
        return {data, isError};
      },
      {wrapper},
    );
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(DRAFT_POLL_MS).toBe(2000);
    await tick(DRAFT_POLL_MS);
    await waitFor(() => expect(fake.reads).toBe(2));
    fake.failReads = true;
    await tick(DRAFT_POLL_MS);
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    await tick(DRAFT_POLL_MS);
    await waitFor(() => expect(fake.reads).toBe(4));
    fake.failReads = false;
    fake.state = {...fake.state, draft: aDraft({status: 'done', version: 4})};
    await tick(DRAFT_POLL_MS);
    await waitFor(() => expect(hook.result.current.data?.draft?.status).toBe('done'));
    const reads = fake.reads;
    await tick(DRAFT_POLL_MS * 3);
    expect(fake.reads).toBe(reads);
  });

  async function refreshes(startRunning: boolean) {
    const page = createProtocolServer();
    server.use(...page.handlers);
    const done = aDraft({status: 'done', version: 4, filled: ['review_title']});
    const fake = serveDraft({draft: startRunning ? aDraft() : done});
    const {queryClient, wrapper} = client();
    queryClient.setQueryData(protocolKeys.document('p1'), page.read());
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const hook = renderHook(() => useProtocolDraft('p1', true), {wrapper});
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    if (startRunning) {
      expect(invalidate).not.toHaveBeenCalled();
      fake.state = {...fake.state, draft: done};
      await act(() => hook.result.current.refetch());
    }
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys).toContainEqual(protocolKeys.document('p1'));
    expect(keys).toContainEqual(protocolKeys.versions('p1'));
  }

  it('refreshes the protocol and every view of it when the draft ends', () => refreshes(true));
  it('refreshes it too when the draft ended before the first state read', () => refreshes(false));

  describe('the draft ended while I was on another tab of the project', () => {
    const scope = screeningKeys.config('p1');
    const projects = projectsListKey('u1');

    /** I start a draft, leave the protocol tab, the draft ends, I come back. */
    async function comeBack(documentOnReturn: 'gone' | 'read first') {
      const page = createProtocolServer();
      server.use(...page.handlers);
      const fake = serveDraft({draft: aDraft()});
      const {queryClient, wrapper} = client();
      queryClient.setQueryData(protocolKeys.document('p1'), page.read());
      const first = renderHook(() => useProtocolDraft('p1', true), {wrapper});
      await waitFor(() => expect(first.result.current.data).toBeDefined());
      first.unmount();
      // The other tabs, read before the draft ended.
      queryClient.setQueryData(scope, {});
      queryClient.setQueryData(projects, []);
      queryClient.setQueryData(runsKeys.all, []);
      page.externalWrite({review_title: 'AI title'});
      fake.state = draftState({draft: aDraft({status: 'done', version: page.versions(), filled: ['review_title']})});
      if (documentOnReturn === 'gone') queryClient.removeQueries({queryKey: protocolKeys.document('p1')});
      else queryClient.setQueryData(protocolKeys.document('p1'), page.read());
      const again = renderHook(() => useProtocolDraft('p1', true), {wrapper});
      await waitFor(() => expect(again.result.current.data?.draft?.status).toBe('done'));
      return {queryClient, hook: again};
    }
    const stale = (queryClient: QueryClient) =>
      [scope, projects, runsKeys.all].map((queryKey) => queryClient.getQueryState(queryKey)?.isInvalidated);

    it.each(['gone', 'read first'] as const)('the other views are read again (the protocol: %s)', async (documentOnReturn) => {
      const {queryClient} = await comeBack(documentOnReturn);
      expect(stale(queryClient)).toEqual([true, true, true]);
    });

    it('once per draft: a later look at the same news refreshes nothing', async () => {
      const {queryClient, hook} = await comeBack('gone');
      for (const queryKey of [scope, projects, runsKeys.all]) queryClient.setQueryData(queryKey, []);
      await act(() => hook.result.current.refetch());
      expect(stale(queryClient)).toEqual([false, false, false]);
    });
  });

  it('an edited field keeps my text when the draft lands, and saving names the clash', async () => {
    const page = createProtocolServer();
    server.use(...page.handlers);
    const fake = serveDraft({draft: aDraft()});
    const {queryClient, wrapper} = client();
    const first = page.read();
    queryClient.setQueryData(protocolKeys.document('p1'), first);
    const hook = renderHook(
      () => {
        const doc = useProtocolDocument('p1', first);
        return {
          doc,
          draft: useProtocolDraft('p1', true),
          title: useProtocolField<string>(doc, 'review_title'),
          condition: useProtocolField<string>(doc, 'condition_studied'),
          clashes: useProtocolFact(doc, openClashKeys),
        };
      },
      {wrapper},
    );
    await waitFor(() => expect(hook.result.current.draft.data).toBeDefined());
    await act(async () => hook.result.current.title.setValue('My title'));
    page.externalWrite({review_title: 'AI title', condition_studied: 'AI condition'});
    fake.state = {...fake.state, draft: aDraft({status: 'done', version: page.versions()})};
    await act(() => hook.result.current.draft.refetch());
    await waitFor(() => expect(queryClient.getQueryData<{version: number}>(protocolKeys.document('p1'))?.version).toBe(page.versions()));
    expect(hook.result.current.title.value).toBe('My title');
    await act(async () => {
      expect(await hook.result.current.doc.save('')).toBe('clash');
    });
    await waitFor(() => expect(hook.result.current.clashes).toBe('review_title'));
  });

  it('asks nothing for a member who cannot edit', async () => {
    const fake = serveDraft();
    const {wrapper} = client();
    const hook = renderHook(() => useProtocolDraft('p1', false), {wrapper});
    await act(() => Promise.resolve());
    expect(hook.result.current.fetchStatus).toBe('idle');
    expect(fake.reads).toBe(0);
  });

  it('gives a text back once per draft, never over a text that is held', () => {
    keepStartText('p1', 'Typed now');
    giveBack('d1', 'Sent before');
    expect(startTextOf('p1')).toBe('Typed now');
    keepStartText('p1', '');
    giveBack('d1', 'Sent before');
    expect(startTextOf('p1')).toBe('Sent before');
    clearStartText('p1');
    giveBack('d1', 'Sent before');
    expect(startTextOf('p1')).toBe('');
    giveBack('d2', 'Sent again');
    expect(startTextOf('p1')).toBe('Sent again');
  });

  it('does nothing with a read the page cancelled: an account switch never hands a text over', async () => {
    let release = () => {};
    const fake = serveDraft({draft: aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'PRIVATE of A'})});
    fake.hold = new Promise<void>((resolve) => (release = resolve));
    const {queryClient, wrapper} = client();
    const hook = renderHook(() => useProtocolDraft('p1', true), {wrapper});
    await waitFor(() => expect(fake.reads).toBe(1));
    // What AuthContext does for another account, with the read still on its way.
    hook.unmount();
    queryClient.clear();
    clearAllStartText();
    release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(startTextOf('p1')).toBe('');
  });
});

describe('the drafts whose text was dropped', () => {
  const KEY = 'prumo:protocol-draft-dismissed';
  const drop = (id: string) => {
    giveBack(id, 'Sent');
    keepStartText('p1', '');
  };
  const comesBack = (id: string) => {
    clearAllStartText();
    giveBack(id, 'Sent');
    return startTextOf('p1') === 'Sent';
  };
  beforeEach(() => useDismissedDrafts.setState({ownerId: null, ids: []}));

  it('survive a reload and a sign-out of the same person, and go for another account', () => {
    adoptDraftOwner('u1');
    drop('dropped');
    expect(localStorage.getItem(KEY)).toContain('dropped');
    useDismissedDrafts.setState({ownerId: null, ids: []});
    adoptDraftOwner('u1');
    expect(comesBack('dropped')).toBe(false);
    adoptDraftOwner(null);
    adoptDraftOwner('u1');
    expect(comesBack('dropped')).toBe(false);
    adoptDraftOwner('u2');
    expect(useDismissedDrafts.getState().ids).toEqual([]);
  });

  it('do not cut a text still held here from its draft, when another tab dropped it', () => {
    adoptDraftOwner('u1');
    giveBack('first', 'Sent');
    localStorage.setItem(KEY, JSON.stringify({ownerId: 'u1', ids: ['second']}));
    const second = aDraft({id: 'second', request_id: 'first', status: 'failed', error_code: 'TIMEOUT', input_text: 'Sent'});
    settleDrafts('p1', draftState({draft: second}));
    expect(startTextOf('p1')).toBe('Sent');
    expect(requestIdOf('p1', {text: 'Sent', kind: 'ask', choice: null})).toBe('second');
  });

  it('merge with what another tab wrote, and stay bounded', () => {
    adoptDraftOwner('u1');
    localStorage.setItem(KEY, JSON.stringify({ownerId: 'u1', ids: ['other-tab']}));
    expect(comesBack('other-tab')).toBe(false);
    drop('mine');
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}').ids).toEqual(['other-tab', 'mine']);
    clearAllStartText();
    for (let n = 0; n < 60; n += 1) drop(`later-${n}`);
    expect(useDismissedDrafts.getState().ids).toHaveLength(50);
  });
});

describe('what a start sends', () => {
  const IDEA = 'Do statins help?';
  const CHOICE = {draft_id: '00000000-0000-4000-8000-0000000000aa', index: 0};
  const ASK = {draft_id: CHOICE.draft_id, version: 0, candidates: []};
  const asWords = (text: string) => ({text, kind: 'ask' as const, choice: null});

  /** The page's two hooks, with the state read answered or failed. */
  async function page(prepare?: (fake: ReturnType<typeof serveDraft>) => void) {
    const fake = serveDraft();
    prepare?.(fake);
    const {queryClient, wrapper} = client();
    const hook = renderHook(
      () => {
        const read = useProtocolDraft('p1', true);
        return {read: {data: read.data, isError: read.isError, refetch: read.refetch}, start: useStartDraft('p1')};
      },
      {wrapper},
    );
    await waitFor(() => expect(hook.result.current.read.data !== undefined || hook.result.current.read.isError).toBe(true));
    const send = async (how?: Parameters<typeof hook.result.current.start.mutateAsync>[0]) => {
      await act(async () => {
        await hook.result.current.start.mutateAsync(how).catch(() => null);
      });
      return fake.posts[fake.posts.length - 1];
    };
    return {fake, queryClient, hook, send};
  }

  it('sends kind only to an API that asks', async () => {
    keepStartText('p1', IDEA);
    const asking = await page((fake) => (fake.post = {status: 429}));
    expect(await asking.send()).toEqual({text: IDEA, request_id: expect.any(String), kind: 'ask'});
    expect(await asking.send({own: true})).toEqual({text: IDEA, request_id: expect.any(String), kind: 'draft'});

    clearAllStartText();
    keepStartText('p1', IDEA);
    const previous = await page((fake) => {
      fake.state = previousDraftState();
      fake.post = {status: 429};
    });
    const first = await previous.send();
    expect(Object.keys(first).sort()).toEqual(['request_id', 'text']);
    // Kept as a draft, so own words are the same request there.
    expect((await previous.send({own: true})).request_id).toBe(first.request_id);

    clearAllStartText();
    keepStartText('p1', IDEA);
    const unread = await page((fake) => {
      fake.failReads = true;
      fake.post = {status: 429};
    });
    expect(Object.keys(await unread.send()).sort()).toEqual(['request_id', 'text']);
  });

  it('one id per text, kind and choice', () => {
    const requests = [
      asWords(IDEA),
      {text: IDEA, kind: 'draft' as const, choice: null},
      {text: IDEA, kind: 'draft' as const, choice: CHOICE},
      {text: IDEA, kind: 'draft' as const, choice: {...CHOICE, index: 1}},
    ];
    const ids = requests.map((request) => requestIdOf('p1', request));
    expect(new Set(ids).size).toBe(4);
    expect(requests.map((request) => requestIdOf('p1', {...request}))).toEqual(ids);
  });

  it('a double press of a choice sends one id; a retry after it failed sends another', async () => {
    const {fake, hook} = await page();
    const how = {choice: CHOICE, text: IDEA};
    await act(async () => {
      await Promise.all([hook.result.current.start.mutateAsync(how), hook.result.current.start.mutateAsync(how)]);
    });
    const [first, second] = fake.posts;
    expect(first).toEqual({request_id: expect.any(String), choice: CHOICE});
    expect(second).toEqual(first);
    const failed = aDraft({request_id: first.request_id, kind: 'draft', status: 'failed', error_code: 'TIMEOUT', input_text: IDEA, ask: ASK});
    fake.state = draftState({draft: failed});
    await act(() => hook.result.current.read.refetch());
    await act(async () => {
      await hook.result.current.start.mutateAsync(how);
    });
    expect(fake.posts).toHaveLength(3);
    expect(fake.posts[2].request_id).not.toBe(first.request_id);
    expect(startTextOf('p1')).toBe('');
  });

  it.each(['ask', 'draft'] as const)('starting over keeps the kind (%s); an edited text asks', async (kind) => {
    const {send} = await page((fake) => (fake.post = {status: 429}));
    const failed = aDraft({kind, status: 'failed', error_code: 'TIMEOUT', input_text: IDEA});
    settleDrafts('p1', draftState({draft: failed}));
    expect(await send()).toEqual({text: IDEA, request_id: failed.id, kind});
    keepStartText('p1', `${IDEA} In adults.`);
    expect(await send()).toEqual({text: `${IDEA} In adults.`, request_id: expect.any(String), kind: 'ask'});
  });

  it('the draft given back last says how its text is sent again', () => {
    const older = aDraft({kind: 'draft', status: 'failed', error_code: 'TIMEOUT', input_text: IDEA});
    requestIdOf('p1', asWords(IDEA));
    const newer = aDraft({request_id: requestIdOf('p1', asWords(IDEA)), status: 'nothing', input_text: IDEA});
    settleDrafts('p1', draftState({kept: older, draft: newer}));
    expect(kindFor('p1', IDEA)).toBe('ask');
    expect(requestIdOf('p1', asWords(IDEA))).toBe(newer.id);
  });

  it.each([
    ['asked', null],
    ['failed', 'TIMEOUT'],
  ] as const)('questions (%s) let go of the text that was sent, and never fill the box', (status, error_code) => {
    const asked = () => {
      const id = requestIdOf('p1', asWords(IDEA));
      const draft = aDraft({request_id: id, status, error_code, ask: ASK, input_text: IDEA});
      return {id, draft};
    };
    keepStartText('p1', IDEA);
    const own = asked();
    settleDrafts('p1', draftState({draft: own.draft}));
    expect(startTextOf('p1')).toBe('');
    settleDrafts('p1', draftState({draft: own.draft}));
    expect(startTextOf('p1')).toBe('');
    // No id is kept for a retry.
    expect(requestIdOf('p1', asWords(IDEA))).not.toBe(own.id);

    clearAllStartText();
    keepStartText('p1', 'Another idea');
    settleDrafts('p1', draftState({draft: asked().draft}));
    expect(startTextOf('p1')).toBe('Another idea');
  });

  it('an idea given back after a save is held, once, and stays gone once cleared', () => {
    const id = requestIdOf('p1', asWords(IDEA));
    keepStartText('p1', IDEA);
    settleDrafts('p1', draftState({draft: aDraft({request_id: id, reading: true})}));
    expect(startTextOf('p1')).toBe('');
    const ended = draftState({draft: aDraft({request_id: id, status: 'asked', ask: null, input_text: IDEA})});
    settleDrafts('p1', ended);
    expect(startTextOf('p1')).toBe(IDEA);
    clearStartText('p1');
    settleDrafts('p1', ended);
    expect(startTextOf('p1')).toBe('');
  });

  it('an account switch keeps nothing of the requests', () => {
    const words = {text: IDEA, kind: 'draft' as const, choice: null};
    const id = requestIdOf('p1', words);
    expect(kindFor('p1', IDEA)).toBe('draft');
    clearAllStartText();
    expect(kindFor('p1', IDEA)).toBe('ask');
    expect(requestIdOf('p1', words)).not.toBe(id);
  });
});
