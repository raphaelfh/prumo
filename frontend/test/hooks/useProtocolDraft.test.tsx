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
import {DRAFT_POLL_MS, useProtocolDraft} from '@/hooks/protocol/useProtocolDraft';
import {runsKeys} from '@/hooks/runs/types';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {screeningKeys} from '@/lib/query-keys/screening';
import {
  adoptDraftOwner,
  clearAllStartText,
  clearStartText,
  keepStartText,
  requestIdOf,
  settleDrafts,
  startTextOf,
  useDismissedDrafts,
} from '@/stores/protocolStartText';
import {aDraft, draftState, serveDraft} from '@/test/helpers/protocolDraft';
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
    expect(requestIdOf('p1', 'Sent')).toBe('second');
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
