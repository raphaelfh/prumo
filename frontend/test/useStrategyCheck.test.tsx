/** When the strategy is checked and counted on PubMed, through the Search view. */
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  checkRead,
  LIMITS_NOTE,
  openNote,
  renderSearch,
  sentence,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  termAction,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const type = (value: string) => fireEvent.change(box(), {target: {value}});
const wait = (ms = 1000) => act(() => vi.advanceTimersByTimeAsync(ms));
const terms = (n: number) => Array.from({length: n}, (_, i) => word(`term ${i + 1}`));
const removeTerm = (name: string) => termAction(name, 'Remove');

function start(document: StrategyDocument = textStrategy(), canReview = true) {
  serveSearches(() => [], canReview);
  const api = serveStrategy(strategyRead(document), {canReview});
  const pubmed = servePubmed();
  renderSearch(STRATEGY_PATH);
  return {api, pubmed};
}

afterEach(() => vi.useRealTimers());

describe('the check of a strategy', () => {
  it('ten quick edits make one check', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const {api, pubmed} = start();
    await waitFor(() => expect(pubmed.checks).toEqual(['asthma']));
    for (let i = 1; i <= 10; i += 1) {
      type(`asthma ${'x'.repeat(i)}`);
      await wait(100);
    }
    await wait(2000);
    expect(api.puts).toHaveLength(1);
    expect(pubmed.checks).toEqual(['asthma', 'asthma xxxxxxxxxx']);
  });

  it('an edit that leaves the query as it was makes no check', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const {api, pubmed} = start();
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    await openNote(LIMITS_NOTE);
    fireEvent.change(screen.getByRole('textbox', {name: LIMITS_NOTE}), {
      target: {value: 'why'},
    });
    await wait(2000);
    expect(api.puts).toHaveLength(1);
    expect(pubmed.checks).toEqual(['asthma']);
  });

  it('an answer for an older query is dropped', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    serveSearches(() => []);
    serveStrategy(strategyRead());
    const pubmed = servePubmed();
    pubmed.answer = (query) => checkRead({count: query === 'asthma' ? 111 : 222});
    const releaseOlder = pubmed.hold('check');
    renderSearch(STRATEGY_PATH);
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    // Only the first answer stays held.
    pubmed.hold('check')();
    type('copd');
    await wait();
    expect(await screen.findByText(sentence(/^222 records on/))).toBeInTheDocument();
    releaseOlder();
    await wait();
    expect(screen.getByText(sentence(/^222 records on/))).toBeInTheDocument();
    expect(screen.queryByText(sentence(/^111 records on/))).toBeNull();
  });
});

describe('the counts of the terms', () => {
  it('counts wait for the check, five terms a call', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(blocksStrategy(...terms(7))));
    const pubmed = servePubmed();
    const check = pubmed.hold('check');
    renderSearch(STRATEGY_PATH);
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(pubmed.counted).toHaveLength(0);
    check();
    await waitFor(() => expect(pubmed.counted).toHaveLength(2));
    expect(pubmed.counted.map((call) => call.length)).toEqual([5, 2]);
  });

  it('an edit stops the counts still to ask', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(blocksStrategy(...terms(12))));
    const pubmed = servePubmed();
    const counts = pubmed.hold('counts');
    renderSearch(STRATEGY_PATH);
    await waitFor(() => expect(pubmed.counted).toHaveLength(1));
    await removeTerm('term 12');
    counts();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pubmed.counted).toHaveLength(1);
    // Saved and checked again, what is left is asked for.
    await waitFor(() => expect(pubmed.counted).toHaveLength(3), {timeout: 3000});
    expect(pubmed.counted.flat()).toEqual(terms(11).map((term) => (term as {text: string}).text));
  });

  it('a term counted before is not asked again', async () => {
    const {pubmed} = start(blocksStrategy(...terms(3)));
    await waitFor(() => expect(pubmed.counted).toHaveLength(1));
    await removeTerm('term 1');
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'sepsis{Enter}');
    await waitFor(() => expect(pubmed.counted).toHaveLength(2), {timeout: 3000});
    expect(pubmed.counted[1]).toEqual(['sepsis']);
  });

  it('a viewer asks nothing', async () => {
    const {pubmed} = start(blocksStrategy(...terms(2)), false);
    await screen.findByText('term 1');
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pubmed.checks).toHaveLength(0);
    expect(pubmed.counted).toHaveLength(0);
    expect(screen.queryByText('Counting...')).toBeNull();
  });
});
