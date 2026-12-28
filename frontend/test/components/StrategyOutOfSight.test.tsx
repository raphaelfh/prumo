/** What the Search view leaves behind once it is gone: a strategy that could not be saved. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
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
  renderSearch,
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
