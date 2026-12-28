/** What could not be read is said in one place of Sources, with one Try again, and the focus stays on the page. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import type {SearchRow} from '@/services/searchService';
import {inPubmed, protocolHolding, runReady, serveRuns, settle} from '@/test/helpers/pubmedRow';
import {
  addSearch,
  blocksStrategy,
  LIST_PATH,
  lostAnswer,
  protocolNaming,
  renderSearch,
  rowAction,
  searchRow,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  STRATEGY_URL,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const FAILURE = /Could not (read|load)/;
/** What is said, by what could not be read. */
const UNREAD = {
  'the list': 'Could not read the searches. Nothing runs until they are read.',
  'the protocol': 'Could not read the protocol. Nothing runs until it is read.',
  both: 'Could not read the protocol and the searches. Nothing runs until both are read.',
};
const lookAgain = async () => {
  await act(() => focusManager.setFocused(false));
  await act(() => focusManager.setFocused(true));
};
afterEach(() => focusManager.setFocused(undefined));

/** One sentence on the failure, in one live region, and one way to try again. */
async function saidOnce(sentence?: string): Promise<HTMLElement> {
  await waitFor(() => expect(screen.queryAllByText(FAILURE).length).toBeGreaterThan(0), {timeout: 4000});
  await settle();
  const said = screen.getAllByText(FAILURE);
  expect(said).toHaveLength(1);
  if (sentence) expect(said[0]).toHaveTextContent(new RegExp(`^${sentence}$`));
  expect(said[0].closest('[role="alert"], [role="status"]')).not.toBeNull();
  const again = screen.getAllByRole('button', {name: 'Try again'});
  expect(again).toHaveLength(1);
  return again[0];
}
async function pressed(again: HTMLElement) {
  await userEvent.click(again);
  expect(document.body).not.toHaveFocus();
  await waitFor(() => expect(screen.queryByText(FAILURE)).toBeNull());
  await settle();
  expect(document.body).not.toHaveFocus();
}

const pubmedRun = searchRow({id: 'ran', source: 'pubmed', query_origin: 'run_here', query_text: 'old[tiab]'});
interface Page {
  rows?: SearchRow[];
  canReview?: boolean;
  open?: () => Promise<unknown>;
}
const PAGES: Record<string, Page> = {
  'PubMed waits': {},
  'PubMed was searched': {rows: [pubmedRun]},
  'a viewer': {canReview: false},
  'the register panel is open': {open: () => addSearch('Search ClinicalTrials.gov')},
  'an update is open': {rows: [pubmedRun], open: () => rowAction('Update search', 'ran')},
  'the paste box is open': {open: () => addSearch('Paste a PubMed query')},
};

describe.each(Object.keys(PAGES))('%s', (name) => {
  const {rows = [], canReview = true, open} = PAGES[name];
  async function start() {
    const protocol = protocolHolding({document: blocksStrategy(word('asthma'))});
    servePubmed();
    serveRegister();
    serveRuns();
    const list = serveSearches(() => rows, canReview);
    serveStrategy(null, {canReview});
    renderSearch(LIST_PATH, {protocol});
    await screen.findByRole('region', {name: 'Databases'});
    await settle();
    await open?.();
    await settle();
    return {protocol, list};
  }

  it.each(['the list', 'the protocol', 'both'] as const)('%s cannot be read again: said once, and Try again keeps the focus', async (what) => {
    const {protocol, list} = await start();
    if (what !== 'the protocol') list.fail = lostAnswer;
    if (what !== 'the list') protocol.query.fail = lostAnswer;
    await lookAgain();
    const again = await saidOnce(UNREAD[what]);
    list.fail = null;
    protocol.query.fail = null;
    await pressed(again);
  }, 10_000);

  it('the button that goes because the window was looked at again leaves the focus on the page', async () => {
    const {list} = await start();
    list.fail = lostAnswer;
    await lookAgain();
    (await saidOnce(UNREAD['the list'])).focus();
    list.fail = null;
    await lookAgain();
    await waitFor(() => expect(screen.queryByText(FAILURE)).toBeNull());
    expect(document.body).not.toHaveFocus();
  }, 10_000);
});

it.each(['the list', 'the protocol', 'both'] as const)('an update whose press could not read %s, its box closed by then: said once', async (what) => {
  const protocol = protocolHolding();
  servePubmed();
  serveRuns();
  const list = serveSearches(() => [pubmedRun]);
  serveStrategy(null);
  renderSearch(LIST_PATH, {protocol});
  await screen.findByRole('region', {name: 'Databases'});
  await settle();
  await rowAction('Update search', 'ran');
  const panel = within(await screen.findByRole('region', {name: 'Update search'}));
  await userEvent.click(panel.getByRole('button', {name: 'Check on PubMed'}));
  const run = await panel.findByRole('button', {name: /^Run and import/});
  await waitFor(() => expect(run).toHaveAttribute('aria-disabled', 'false'));
  const release = list.hold();
  if (what !== 'the protocol') list.fail = lostAnswer;
  if (what !== 'the list') protocol.query.fail = lostAnswer;
  await userEvent.click(run);
  await userEvent.click(panel.getByRole('button', {name: 'Close'}));
  release();
  // The protocol is asked once more before it counts as not read.
  await screen.findByText(UNREAD[what]);
  const again = await saidOnce(UNREAD[what]);
  list.fail = null;
  protocol.query.fail = null;
  await pressed(again);
}, 10_000);

it.each(['the list', 'both'] as const)('%s was never read: said, and Try again keeps the focus', async (what) => {
  const protocol = protocolHolding();
  if (what === 'both') protocol.query.fail = lostAnswer;
  servePubmed();
  const list = serveSearches(() => []);
  list.fail = lostAnswer;
  serveStrategy(null);
  renderSearch(LIST_PATH, {protocol});
  await screen.findByText(UNREAD[what], {}, {timeout: 4000});
  const again = await saidOnce(UNREAD[what]);
  list.fail = null;
  protocol.query.fail = null;
  await pressed(again);
});

it('the protocol was never read, with the register panel open: said once', async () => {
  const protocol = protocolHolding({document: blocksStrategy(word('asthma'))});
  protocol.query.fail = lostAnswer;
  servePubmed();
  serveRegister();
  serveSearches(() => []);
  serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  renderSearch(`${LIST_PATH}&searchPanel=register`, {protocol});
  const again = await saidOnce(UNREAD['the protocol']);
  protocol.query.fail = null;
  await pressed(again);
}, 10_000);

describe('the strategy in Search cannot be read', () => {
  function start(protocol: ReturnType<typeof protocolNaming>, canReview = true, rows: SearchRow[] = []) {
    servePubmed();
    serveRegister();
    serveSearches(() => rows, canReview);
    const strategy = {fails: true};
    serveStrategy(strategyRead(blocksStrategy(word('asthma'))), {canReview});
    server.use(http.get(STRATEGY_URL, () => (strategy.fails ? lostAnswer() : undefined)));
    renderSearch(LIST_PATH, {protocol});
    return strategy;
  }
  const nothingFalse = () => {
    expect(screen.queryByText('No search yet')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Build a search'})).toBeNull();
  };

  it('PubMed is planned: its row says so, and Try again reads it', async () => {
    const strategy = start(protocolNaming('PubMed'));
    const again = await saidOnce();
    expect((await inPubmed()).getByRole('status')).toHaveTextContent('Could not load the strategy');
    nothingFalse();
    strategy.fails = false;
    await pressed(again);
    await runReady();
    nothingFalse();
  });

  it('nothing is planned and nothing was searched: the page says so', async () => {
    const strategy = start(protocolNaming());
    const again = await saidOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the strategy');
    nothingFalse();
    strategy.fails = false;
    await pressed(again);
    await runReady();
  });

  it('a viewer is told too', async () => {
    start(protocolNaming(), false);
    await saidOnce();
    nothingFalse();
  });

  it('with the register panel open, the panel says it', async () => {
    const strategy = start(protocolNaming('PubMed'));
    await saidOnce();
    await addSearch('Search ClinicalTrials.gov');
    const again = await saidOnce();
    nothingFalse();
    strategy.fails = false;
    await pressed(again);
  });

  it('a protocol with a query of its own does not need it', async () => {
    start(protocolHolding());
    await runReady();
    await settle();
    expect(screen.queryByText(FAILURE)).toBeNull();
  });

  it('the protocol fails too: said once, and Try again reads both', async () => {
    const protocol = protocolNaming('PubMed');
    protocol.query.fail = lostAnswer;
    const strategy = start(protocol);
    const again = await saidOnce();
    protocol.query.fail = null;
    strategy.fails = false;
    await pressed(again);
    await runReady();
  }, 10_000);

  it('it is there and empty: Build a search', async () => {
    servePubmed();
    serveSearches(() => []);
    server.use(
      http.get(STRATEGY_URL, () =>
        HttpResponse.json({ok: true, data: {strategy: null, concepts: [], keywords: [], can_review: true}}),
      ),
    );
    renderSearch(LIST_PATH, {protocol: protocolNaming('PubMed')});
    expect(await (await inPubmed()).findByRole('button', {name: 'Build a search'})).toBeInTheDocument();
    expect(screen.queryByText(FAILURE)).toBeNull();
  });
});
