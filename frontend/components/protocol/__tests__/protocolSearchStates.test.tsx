/** The states of the Search view: loading, empty, error, and a person who may only read. */
import {act, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  lostAnswer,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {server} from '@/test/mocks/server';

const ONLY_REVIEWERS = 'Only reviewers and managers can check PubMed.';
const saved = () => strategyRead(blocksStrategy(word('asthma')));
const term = () => screen.findByText('asthma', {selector: 'li > span'});
const readOnly = (stored: ProtocolRead): ProtocolRead => ({...stored, can_edit: false});

function serve(strategy: ReturnType<typeof strategyRead> | null, canReview = true) {
  serveSearches(() => [], canReview);
  const pubmed = servePubmed();
  const api = serveStrategy(strategy, {canReview});
  return {api, pubmed, suggestions: serveSuggestions()};
}

describe('Search view', () => {
  it('Search view, loading: the skeleton', async () => {
    const {api} = serve(saved());
    const answer = api.hold();
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByTestId('strategy-skeleton')).toBeVisible();
    expect(screen.queryByRole('button', {name: /^Build/})).toBeNull();
    answer();
    expect(await term()).toBeVisible();
    expect(screen.queryByTestId('strategy-skeleton')).toBeNull();
  });

  it('Search view, empty: the start screen', async () => {
    serve(null);
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByRole('heading', {name: 'Start a search strategy'})).toBeVisible();
    expect(screen.getByRole('button', {name: 'Build a search'})).toBeEnabled();
    expect(screen.getByRole('button', {name: 'Paste a PubMed query'})).toBeEnabled();
  });

  it('Search view, error: could not load, and Try again reads it', async () => {
    serve(saved());
    server.use(http.get(STRATEGY_URL, () => lostAnswer(), {once: true}));
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByText('Could not load the strategy')).toBeVisible();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await term()).toBeVisible();
  });

  it('Search view, no right: a viewer reads the whole strategy and gets no write control', async () => {
    serve(saved(), false);
    renderSearch(STRATEGY_PATH, {read: readOnly});
    expect(await term()).toBeVisible();
    expect(screen.getByText(/Only reviewers and managers can change it/)).toBeVisible();
    expect(screen.queryByRole('textbox', {name: 'Add a word or a phrase'})).toBeNull();
    for (const name of ['Start over', 'Add a limit', 'Remove asthma', /^Run and import/, /^Suggest/]) {
      expect(screen.queryByRole('button', {name})).toBeNull();
    }
  });

  it('a viewer is told who can check PubMed, and nothing is asked', async () => {
    const {pubmed, suggestions} = serve(saved(), false);
    renderSearch(STRATEGY_PATH, {read: readOnly});
    await term();
    const pane = screen.getByRole('complementary', {name: 'PubMed, all concepts together'});
    expect(pane).toContainElement(screen.getByText(ONLY_REVIEWERS));
    await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
    expect([pubmed.checks, pubmed.counted, suggestions.reads]).toEqual([[], [], 0]);
  });

  it('a reviewer is not told so, and PubMed is asked', async () => {
    const {pubmed} = serve(saved());
    renderSearch(STRATEGY_PATH);
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    expect(screen.queryByText(ONLY_REVIEWERS)).toBeNull();
  });
});
