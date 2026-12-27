/** What the Search view leaves behind once it is hidden or gone: a run under way, and a strategy that could not be saved. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {
  blocksStrategy,
  lostAnswer,
  refusal,
  renderSearch,
  RUN_URL,
  searchStarted,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const LATER = {timeout: 3000};
const LOST = 'The search strategy you changed is not saved and will be lost.';
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const settle = (ms = 80) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

let said: MockInstance<typeof toast.error>;
beforeEach(() => {
  said = vi.spyOn(toast, 'error');
  act(() => usePubmedImportRuns.getState().adoptOwner('ana'));
});
afterEach(() => {
  clearAllStrategyDrafts();
  act(() => usePubmedImportRuns.getState().adoptOwner(null));
  vi.restoreAllMocks();
});

function start() {
  servePubmed();
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  renderSearch(STRATEGY_PATH);
  return api;
}

describe('a run from Search that ends while another view of the protocol is on screen', () => {
  async function running(answer: () => Response) {
    start();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sent = {count: 0};
    server.use(
      http.post(RUN_URL, async () => {
        sent.count += 1;
        await gate;
        return answer();
      }),
    );
    const run = await screen.findByRole('button', {name: /^Run and import/});
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);
    await waitFor(() => expect(sent.count).toBe(1));
    return () => act(async () => release());
  }

  it.each([
    ['refused', () => refusal(502, 'EXTERNAL_SERVICE_ERROR'), 'PubMed did not answer. Nothing was saved.', 'Document view'],
    ['lost', lostAnswer, 'No answer came back. The search may have been saved', 'Board view'],
    [
      'saved without its import',
      () => HttpResponse.json({ok: true, data: searchStarted({sync_run_id: null, import_status: 'failed'})}, {status: 202}),
      'The search is saved, but its import did not',
      'Document view',
    ],
  ])('%s: it is told once, and nothing on return', async (_, answer, message, view) => {
    const release = await running(answer);
    await press(view);
    await release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await settle();
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0][0]).toContain(message);
    await press('Strategy view');
    expect(await screen.findByRole('button', {name: /^Run and import/})).toBeVisible();
    await settle();
    expect(screen.queryByText((text) => text.includes(message))).toBeNull();
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('back on screen before it ends, it is said there alone', async () => {
    const release = await running(() => refusal(502, 'EXTERNAL_SERVICE_ERROR'));
    await press('Document view');
    await press('Strategy view');
    await release();
    expect(await screen.findByRole('alert')).toHaveTextContent('did not answer');
    await settle();
    expect(said).not.toHaveBeenCalled();
  });
});

describe('a strategy not saved, off Search', () => {
  /** Refused, and refused again as Search is left. */
  async function failedAndLeft() {
    const api = start();
    server.use(http.put('*/api/v1/projects/:projectId/search-strategy', lostAnswer));
    await userEvent.type(await screen.findByRole('textbox', {name: 'Add a term'}), 'sepsis{Enter}');
    await screen.findByText('Not saved', {}, LATER);
    await act(async () => window.history.pushState(null, '', '/projects/p1?tab=articles&articlesTab=sources'));
    await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
    await waitFor(() => expect(said).toHaveBeenCalled());
    return api;
  }
  const armed = () => !window.dispatchEvent(new Event('beforeunload', {cancelable: true}));

  it('a sign-out asks about it, and so does closing the tab; a move inside the app does not', async () => {
    await failedAndLeft();
    expect(armed()).toBe(true);
    await press('Go to PRISMA');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await press('Sign out');
    const asked = await screen.findByRole('alertdialog', {name: 'Leave without saving?'});
    expect(asked).toHaveTextContent(LOST);
    expect(asked).not.toHaveTextContent('on this page');
    await userEvent.click(within(asked).getByRole('button', {name: 'Keep editing'}));
    expect(window.location.pathname).toBe('/projects/p1');
    await press('Sign out');
    await press('Leave without saving');
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
  });

  it('nothing asks once nothing is kept', async () => {
    await failedAndLeft();
    act(() => clearAllStrategyDrafts());
    expect(armed()).toBe(false);
    await press('Sign out');
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
  });
});
