/**
 * The queue opened while its list is empty: still being read, read and really empty, not readable, or
 * offline. Only a list that was read says that nothing is left. Real screens and queue; only the API
 * is mocked.
 */
import {onlineManager} from '@tanstack/react-query';
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);

import {fail, records, RECORDS_URL} from '@/components/screening/__tests__/screening.fixtures';
import type {AppQueryClient} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningPhase} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {address, backend, button, client, key, mount, navigate, ONE, pause, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

const NOT_LOADED = 'Could not load the articles';
const WAITS = {status: 'awaiting_me'} as const;

/** The cache holds a read from before any record waited. */
const emptyBefore =
  (phase: ScreeningPhase = 'title_abstract') =>
  (cache: AppQueryClient) =>
    void cache.setQueryData(screeningKeys.records('p1', phase), {...records([], phase), undoable: null});

/** The reads of the lists wait until the returned function is called. */
function slowLists() {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(http.get(RECORDS_URL, async () => void (await hold)));
  return release;
}
/** …and here they fail while `fails`. */
function failingLists() {
  const state = {fails: true};
  server.use(http.get(RECORDS_URL, () => (state.fails ? fail(500, 'INTERNAL_ERROR') : undefined)));
  return state;
}

describe('TitleRecord: the queue opened on an empty list', () => {
  it.each(['title_abstract', 'full_text'] as const)('%s: waits for the read on its way, and opens its first record', async (phase) => {
    backend({1: WAITS}, {texts: {1: WAITS}});
    const release = slowLists();
    mount(ONE, `${phase}&read=1`, emptyBefore(phase));
    await pause(50);
    expect(address()).toBe(`${phase}&read=1`);
    release();
    expect(await reading('Barros')).toHaveFocus();
    expect(address()).toBe(`${phase}&read=1`);
  });

  it('goes to the list once the list was read and nothing is left', async () => {
    backend({});
    const release = slowLists();
    mount(ONE, 'title_abstract&read=1', emptyBefore());
    await pause(50);
    expect(address()).toBe('title_abstract&read=1');
    release();
    await waitFor(() => expect(address()).toBe('title_abstract'));
  });

  it('records that come after that are offered on the list, which stays until the person opens them', async () => {
    const {patch} = backend({1: {status: 'awaiting_others'}});
    mount(ONE, 'title_abstract&read=1');
    await waitFor(() => expect(address()).toBe('title_abstract'));
    patch('a1', WAITS);
    await act(() => client.invalidateQueries({queryKey: screeningKeys.records('p1')}));
    const start = await screen.findByRole('button', {name: /^Start/});
    expect(address()).toBe('title_abstract');
    await userEvent.click(start);
    expect(await reading('Barros')).toHaveFocus();
  });

  it('a list that is not read again: one line with Retry, and no claim that nothing is left', async () => {
    backend({1: WAITS});
    const lists = failingLists();
    mount(ONE, 'title_abstract&read=1', emptyBefore());
    const main = within(screen.getByRole('main'));
    expect(await main.findByText(NOT_LOADED)).toBeInTheDocument();
    expect(main.queryByText('The list of articles was not read again.')).toBeNull();
    expect(address()).toBe('title_abstract&read=1');
    lists.fails = false;
    await userEvent.click(button('Retry'));
    expect(await reading('Barros')).toHaveFocus();
  });

  it.each([
    ['an older read is there', emptyBefore()],
    ['nothing was read yet', undefined],
  ])('offline, %s: it says so, and opens the first record once online', async (_what, before) => {
    backend({1: WAITS});
    const lists = failingLists();
    onlineManager.setOnline(false);
    try {
      mount(ONE, 'title_abstract&read=1', before);
      expect(await screen.findByText(NOT_LOADED)).toBeInTheDocument();
      expect(address()).toBe('title_abstract&read=1');
    } finally {
      lists.fails = false;
      act(() => onlineManager.setOnline(true));
    }
    expect(await reading('Barros')).toHaveFocus();
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });
});

describe('TitleRecord: the last answer', () => {
  it('leads to the list at once, also while the list is read; Back is not the empty queue', async () => {
    const {state} = backend({1: WAITS});
    mount(ONE, 'title_abstract');
    await userEvent.click(await screen.findByRole('button', {name: /^Start/}));
    await reading('Barros');
    const release = slowLists();
    act(() => void client.invalidateQueries({queryKey: screeningKeys.records('p1')}));
    key('i');
    await waitFor(() => expect(address()).toBe('title_abstract'));
    release();
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    await act(async () => navigate(-1));
    expect(address()).toBe('title_abstract');
  });
});
