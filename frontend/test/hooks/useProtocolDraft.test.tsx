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
import {protocolKeys} from '@/lib/query-keys/protocol';
import {clearAllStartText, clearStartText, keepStartText, returnStartText, startTextOf} from '@/stores/protocolStartText';
import {aDraft, serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

function client() {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return {queryClient, wrapper};
}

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
    returnStartText('p1', 'd1', 'Sent before');
    expect(startTextOf('p1')).toBe('Typed now');
    keepStartText('p1', '');
    returnStartText('p1', 'd1', 'Sent before');
    expect(startTextOf('p1')).toBe('Sent before');
    clearStartText('p1');
    returnStartText('p1', 'd1', 'Sent before');
    expect(startTextOf('p1')).toBe('');
    returnStartText('p1', 'd2', 'Sent again');
    expect(startTextOf('p1')).toBe('Sent again');
  });

  it('remembers a dropped returned text in this browser, for this account only', async () => {
    const {useStartTextStore} = await import('@/stores/protocolStartText');
    const adopt = (id: string | null) => useStartTextStore.getState().adoptOwner(id);
    adopt('u1');
    returnStartText('p1', 'dropped', 'Sent');
    keepStartText('p1', '');
    expect(localStorage.getItem('prumo:protocol-draft-dismissed')).toContain('dropped');
    // A reload: nothing in memory, the same account announced again.
    clearAllStartText();
    adopt('u1');
    returnStartText('p1', 'dropped', 'Sent');
    expect(startTextOf('p1')).toBe('');
    // Bounded: an old one is forgotten after many.
    for (let n = 0; n < 60; n += 1) {
      returnStartText('p1', `later-${n}`, 'x');
      clearStartText('p1');
    }
    expect(useStartTextStore.getState().dismissed).toHaveLength(50);
    adopt('u2');
    expect(useStartTextStore.getState().dismissed).toEqual([]);
  });
});
