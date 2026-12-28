/** PubMed's row runs the query of the protocol, or the working strategy, and says why when it cannot. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {localToday} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';
import {patchStrategyDraft, strategySessionOf} from '@/stores/strategyDrafts';
import {protocolHolding, inPubmed, pubmedRow, QUERY, runReady, serveRuns, settle} from '@/test/helpers/pubmedRow';
import {
  addSearch,
  blocksStrategy,
  checkRead,
  LIST_PATH,
  lostAnswer,
  protocolNaming,
  refusal,
  renderSearch,
  RUN_URL,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const WORKING = 'asthma[tiab]';
const strategy = (text = WORKING, version = 7) => strategyRead(textStrategy(text), version);
const DIFFERENT = "The strategy in Search is different. Sources uses the protocol's query.";
const SAVE_IT = 'Not in the protocol yet. Save it to the protocol in Search.';
const NOT_SAVED = 'Not in the protocol yet. A manager saves it in Search.';
const box = () => screen.findByRole('textbox', {name: 'PubMed query'});

interface Start {
  protocol?: ReturnType<typeof protocolHolding>;
  working?: ReturnType<typeof strategy> | null;
  rows?: SearchRow[];
  canReview?: boolean;
  /** May save to the protocol. */
  canEdit?: boolean;
  path?: string;
}
function start({protocol = protocolHolding(), working = null, rows = [], canReview = true, canEdit = true, path}: Start = {}) {
  const pubmed = servePubmed();
  const runs = serveRuns();
  const served = {rows};
  const list = serveSearches(() => served.rows, canReview);
  const stored = serveStrategy(working, {canReview});
  const {queryClient} = renderSearch(path, {protocol, read: (stored) => ({...stored, can_edit: canEdit})});
  /** The next run is stored as `row`, and is in the list from then on. */
  const storeRun = (row: SearchRow, answer = searchStarted({count: 812})) => {
    runs.answer = () => {
      served.rows = [row];
      return answer;
    };
  };
  return {protocol, pubmed, runs, served, list, stored, queryClient, storeRun};
}
const newRow = searchRow({id: 'new', source: 'pubmed', query_text: QUERY, query_origin: 'run_here'});

afterEach(() => focusManager.setFocused(undefined));

describe('what is run', () => {
  it("saved: the count, then one run of the protocol's query", async () => {
    const {pubmed, runs, storeRun} = start({working: strategy()});
    const run = await runReady();
    expect(pubmed.checks).toEqual([QUERY]);
    storeRun(newRow);
    await userEvent.click(run);
    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).toHaveFocus());
    expect(runs.bodies).toEqual([{query_text: QUERY, strategy_version: 4, searched_on: localToday()}]);
  });

  it('typed: said, checked only on a press, never run directly', async () => {
    const typed = 'heart failure, any wording';
    const {pubmed, runs} = start({protocol: protocolHolding({origin: 'typed', protocol_text: typed, query_text: null, strategy_version: null})});
    const row = await inPubmed();
    expect(await row.findByText("The protocol's text was typed by hand")).toBeInTheDocument();
    expect(row.queryByRole('button', {name: /^Run/})).toBeNull();
    expect(row.queryByRole('button', {name: 'Build a search'})).toBeNull();
    await userEvent.click(row.getByRole('button', {name: 'Check it as a PubMed query'}));
    expect(await box()).toHaveValue(typed);
    await settle();
    expect(pubmed.checks).toEqual([]);
    await userEvent.click(screen.getByRole('button', {name: 'Check on PubMed'}));
    await waitFor(() => expect(pubmed.checks).toEqual([typed]));
    expect(runs.bodies).toEqual([]);
  });

  it('typed with a working strategy offers it, and says it is not in the protocol yet', async () => {
    const {pubmed, runs} = start({
      protocol: protocolHolding({origin: 'typed', protocol_text: 'by hand', query_text: null, strategy_version: null}),
      working: strategy(),
    });
    const run = await runReady();
    const row = await inPubmed();
    expect(row.getByRole('button', {name: 'Check it as a PubMed query'})).toBeInTheDocument();
    expect(await row.findByText(SAVE_IT)).toBeInTheDocument();
    expect(pubmed.checks).toEqual([WORKING]);
    await userEvent.click(run);
    await waitFor(() => expect(runs.bodies).toMatchObject([{query_text: WORKING, strategy_version: 7}]));
  });

  it('none: runs the working strategy with its version', async () => {
    const {pubmed, runs, storeRun} = start({protocol: protocolNaming('PubMed'), working: strategy()});
    const release = pubmed.hold('check');
    const row = await inPubmed();
    const waiting = await row.findByRole('button', {name: 'Run the working strategy'});
    expect(waiting).toHaveAttribute('aria-disabled', 'true');
    expect(waiting).toHaveAccessibleDescription(/Checking/);
    release();
    const run = await runReady();
    expect(await row.findByText(SAVE_IT)).toBeInTheDocument();
    storeRun(newRow);
    await userEvent.click(run);
    await waitFor(() =>
      expect(runs.bodies).toEqual([{query_text: WORKING, strategy_version: 7, searched_on: localToday()}]),
    );
  });

  it('a reviewer who cannot save to the protocol reads that a manager does', async () => {
    start({protocol: protocolNaming('PubMed'), working: strategy(), canEdit: false});
    await runReady();
    await settle();
    const row = await inPubmed();
    expect(row.getByText(NOT_SAVED)).toBeInTheDocument();
    expect(row.queryByText(SAVE_IT)).toBeNull();
  });

  it('none without a strategy offers Build a search and asks PubMed nothing', async () => {
    const {pubmed} = start({protocol: protocolNaming('PubMed')});
    const row = await inPubmed();
    const build = await row.findByRole('button', {name: 'Build a search'});
    expect(row.getAllByRole('button')).toHaveLength(1);
    await settle();
    expect(pubmed.checks).toEqual([]);
    await userEvent.click(build);
    expect(new URLSearchParams(window.location.search).get('protocolTab')).toBe('search');
  });

  it('a working strategy with unsaved changes is not run, and stays as it was', async () => {
    const working = strategy();
    const {pubmed, runs} = start({protocol: protocolNaming('PubMed'), working});
    await runReady();
    pubmed.checks.length = 0;
    act(() => patchStrategyDraft('p1', {local: {document: textStrategy('asthma[tiab] OR wheeze'), base: working}}));
    const before = strategySessionOf('p1');
    const row = await inPubmed();
    expect(await row.findByText('The strategy in Search has changes that are not saved.')).toBeInTheDocument();
    for (const button of row.queryAllByRole('button', {name: /^Run/})) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/changes that are not saved/);
      await userEvent.click(button);
    }
    await settle();
    expect(runs.bodies).toEqual([]);
    expect(pubmed.checks).toEqual([]);
    await userEvent.click(row.getByRole('button', {name: 'Open Search'}));
    expect(new URLSearchParams(window.location.search).get('protocolTab')).toBe('search');
    expect(strategySessionOf('p1').local).toEqual(before.local);
  });

  it('PubMed not planned, with a strategy: the row is there', async () => {
    start({protocol: protocolNaming('Embase'), working: strategy()});
    await runReady();
    expect((await inPubmed()).getByText('Not searched')).toBeInTheDocument();
  });

  it('the route missing: the working strategy with its version', async () => {
    const protocol = protocolNaming();
    protocol.query.fail = () => refusal(404, 'NOT_FOUND');
    const {runs} = start({protocol, working: strategy()});
    await userEvent.click(await runReady());
    await waitFor(() => expect(runs.bodies).toMatchObject([{query_text: WORKING, strategy_version: 7}]));
    expect(screen.queryByText(DIFFERENT)).toBeNull();
  });

  it.each([
    [0, 'Log it as zero results'],
    [1, 'Run and import 1 record'],
  ])('a count of %i has its own words', async (count, words) => {
    const {pubmed} = start({working: null});
    pubmed.answer = () => checkRead({count});
    expect(await runReady(words)).toBeInTheDocument();
  });
});

describe('the one filled button', () => {
  const filled = () =>
    screen.getAllByRole('button').filter((one) => one.classList.contains('bg-primary')).map((one) => one.textContent);

  it.each([
    ['Paste a PubMed query', 'Check on PubMed'],
    ['Search ClinicalTrials.gov', 'Run'],
    ['Log a search I already ran', 'Log the search'],
  ])('is Run of the row, and with %s open that of the panel', async (entry, primary) => {
    serveRegister();
    start({protocol: protocolHolding({document: blocksStrategy(word('asthma'))})});
    const run = await runReady();
    expect(filled()).toEqual([run.textContent]);
    await addSearch(entry);
    await waitFor(() => expect(filled()).toEqual([primary]));
    if (!entry.startsWith('Paste')) expect(run).toBeVisible();
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(filled()).toEqual([run.textContent]));
  });

  it('an address that names no panel changes nothing', async () => {
    start({path: `${LIST_PATH}&searchPanel=other`});
    const run = await runReady();
    expect(filled()).toEqual([run.textContent]);
  });
});

describe('when it is not run', () => {
  it('above 9,999 the run is off, says why, and Split opens the box with the query and the advice', async () => {
    const protocol = protocolHolding();
    const pubmed = servePubmed();
    pubmed.answer = () => checkRead({count: 23456});
    const runs = serveRuns();
    serveSearches(() => []);
    serveStrategy(null);
    renderSearch(LIST_PATH, {protocol});
    const row = await inPubmed();
    const run = await row.findByRole('button', {name: 'Run and import 23,456 records'});
    expect(run).toHaveAttribute('aria-disabled', 'true');
    expect(run).toHaveAccessibleDescription(/PubMed found 23,456 records\. One search can bring in 9,999\./);
    await userEvent.click(run);
    await userEvent.click(row.getByRole('button', {name: 'Split and run in parts'}));
    expect(await box()).toHaveValue(QUERY);
    expect(screen.getByText(/^Split it by publication date/)).toBeInTheDocument();
    expect(await box()).toHaveAccessibleDescription(/^Split it by publication date/);
    expect(document.body).not.toHaveTextContent('limit of dates in place');
    expect(runs.bodies).toEqual([]);
  });

  const typedByHand = () => protocolHolding({origin: 'typed', protocol_text: 'by hand', query_text: null, strategy_version: null});
  const LARGE = 'Strategy in Search: 12,000 records. One search can bring in 9,999.';

  it.each([
    ['none', () => protocolNaming('PubMed')],
    ['typed', typedByHand],
  ])('origin %s, the working strategy above the limit: the count says whose it is', async (_, protocol) => {
    const {pubmed} = start({protocol: protocol(), working: strategy()});
    pubmed.answer = () => checkRead({count: 12000});
    const row = await inPubmed();
    const run = await row.findByRole('button', {name: 'Run and import 12,000 records'});
    expect(row.getByRole('status')).toHaveTextContent(LARGE);
    expect(run).toHaveAccessibleDescription(new RegExp(LARGE));
    expect(row.queryByText(/PubMed found/)).toBeNull();
  });

  it.each([
    ['none', () => protocolNaming('PubMed')],
    ['typed', typedByHand],
  ])('origin %s, a run of the working strategy refused as too large: the count says whose it is', async (_, protocol) => {
    const {runs} = start({protocol: protocol(), working: strategy()});
    const run = await runReady();
    runs.answer = () =>
      Response.json(
        {ok: false, error: {code: 'SEARCH_TOO_LARGE', message: 'x', details: {count: 12000, limit: 9999}}},
        {status: 422},
      );
    await userEvent.click(run);
    const row = await inPubmed();
    expect(await row.findByRole('alert')).toHaveTextContent(LARGE);
    expect(row.queryByText(/PubMed found/)).toBeNull();
  });

  it('a refused run for a changed strategy asks again and says nothing was run', async () => {
    const {runs, protocol, list, stored} = start();
    const run = await runReady();
    runs.answer = () => refusal(409, 'STRATEGY_CHANGED');
    // The press itself reads the first two once.
    const [reads, lists, strategies] = [protocol.query.gets + 1, list.count + 1, stored.gets];
    await userEvent.click(run);
    const row = await inPubmed();
    expect(await row.findByRole('alert')).toHaveTextContent('The query changed before this run. Nothing was run.');
    await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(reads));
    await waitFor(() => expect(list.count).toBeGreaterThan(lists));
    await waitFor(() => expect(stored.gets).toBeGreaterThan(strategies));
    await runReady();
    expect(runs.bodies).toHaveLength(1);
  });

  it('a run found too large at the press says its count, also once Split opened the box', async () => {
    const {runs} = start();
    const run = await runReady();
    runs.answer = () =>
      Response.json(
        {ok: false, error: {code: 'SEARCH_TOO_LARGE', message: 'x', details: {count: 10500, limit: 9999}}},
        {status: 422},
      );
    await userEvent.click(run);
    const row = await inPubmed();
    expect(await row.findByRole('alert')).toHaveTextContent('PubMed found 10,500 records. One search can bring in 9,999.');
    expect(await row.findByRole('button', {name: 'Split and run in parts'})).toBeInTheDocument();
    await settle();
    expect(row.getByRole('button', {name: /^Run and import/})).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(row.getByRole('button', {name: 'Split and run in parts'}));
    expect(await box()).toHaveValue(QUERY);
    await settle();
    expect(row.getByRole('alert')).toHaveTextContent('PubMed found 10,500 records. One search can bring in 9,999.');
    // The box runs it from here on.
    expect(row.queryByRole('button', {name: /^Run and import/})).toBeNull();
    expect(runs.bodies).toHaveLength(1);
  });

  it("while a pasted run is busy, its panel closed, the row's is off", async () => {
    const {runs} = start({path: `${LIST_PATH}&searchPanel=paste`});
    const release = runs.hold();
    await userEvent.type(await box(), 'wheeze');
    await userEvent.click(screen.getByRole('button', {name: 'Check on PubMed'}));
    const panel = within(await screen.findByRole('region', {name: 'Paste a PubMed query'}));
    await userEvent.click(await panel.findByRole('button', {name: /Run and import/}));
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
    await userEvent.click(panel.getByRole('button', {name: 'Close'}));
    const run = await (await inPubmed()).findByRole('button', {name: /^Run and import/});
    expect(run).toHaveAttribute('aria-disabled', 'true');
    expect(run).toHaveAccessibleDescription(/Running/);
    await userEvent.click(run);
    expect(runs.bodies).toHaveLength(1);
    release();
    await runReady();
  });

  it('the count failed: Check again, no run', async () => {
    const protocol = protocolHolding();
    const pubmed = servePubmed();
    pubmed.answer = lostAnswer;
    serveSearches(() => []);
    serveStrategy(null);
    renderSearch(LIST_PATH, {protocol});
    const row = await inPubmed();
    const again = await row.findByRole('button', {name: 'Check again'});
    expect(row.getByRole('status')).not.toBeEmptyDOMElement();
    expect(row.queryByRole('button', {name: /^Run/})).toBeNull();
    expect(pubmed.checks).toHaveLength(1);
    pubmed.answer = () => checkRead();
    await userEvent.click(again);
    await runReady();
    expect(pubmed.checks).toHaveLength(2);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('hidden, or with a live PubMed run, nothing is checked', async () => {
    const {pubmed, served} = start({rows: [searchRow({id: 'live', source: 'pubmed'})], working: strategy()});
    await pubmedRow();
    await settle();
    expect(pubmed.checks).toEqual([]);
    expect((await inPubmed()).queryByRole('button', {name: /^Run and|^Run the/})).toBeNull();
    // Hidden, and the run is withdrawn meanwhile.
    await userEvent.click(screen.getByRole('button', {name: 'Articles view'}));
    served.rows = [];
    await settle();
    expect(pubmed.checks).toEqual([]);
    await userEvent.click(screen.getByRole('button', {name: 'Sources view'}));
    await runReady();
    expect(pubmed.checks).toEqual([QUERY]);
  });

  it('the protocol answers while Articles is shown: its query is counted only on return', async () => {
    const protocol = protocolHolding();
    let release = () => {};
    protocol.query.hold = new Promise<void>((resolve) => (release = resolve));
    const {pubmed} = start({protocol});
    // The searches are on screen; PubMed has no row yet.
    await screen.findByRole('region', {name: 'Registers'});
    await userEvent.click(screen.getByRole('button', {name: 'Articles view'}));
    protocol.query.hold = null;
    release();
    await settle();
    expect(pubmed.checks).toEqual([]);
    await userEvent.click(screen.getByRole('button', {name: 'Sources view'}));
    await runReady();
    expect(pubmed.checks).toEqual([QUERY]);
  });

  it('hidden from the start of an answer, the new version is counted only on return', async () => {
    const {pubmed, protocol} = start();
    await runReady();
    await userEvent.click(screen.getByRole('button', {name: 'Articles view'}));
    protocol.query.read = {...protocol.query.read, query_text: 'new[tiab]', strategy_version: 5};
    await settle();
    expect(pubmed.checks).toEqual([QUERY]);
    await userEvent.click(screen.getByRole('button', {name: 'Sources view'}));
    await waitFor(() => expect(pubmed.checks).toEqual([QUERY, 'new[tiab]']));
  });
});

describe('who and how often', () => {
  it("a reviewer without a manager's right can run", async () => {
    // The list says `can_review`; nothing here asks for a manager.
    const {runs} = start({working: strategy()});
    await userEvent.click(await runReady());
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
  });

  it('a viewer sends no check', async () => {
    const {pubmed} = start({canReview: false, working: strategy()});
    expect(await screen.findByText(DIFFERENT)).toBeInTheDocument();
    const row = await inPubmed();
    await settle();
    expect(pubmed.checks).toEqual([]);
    expect(row.queryAllByRole('button')).toEqual([]);
    expect(row.getByRole('status')).toBeEmptyDOMElement();
  });

  it('the same version is counted once, through a return and a window focus', async () => {
    const {pubmed, list} = start();
    await runReady();
    await userEvent.click(screen.getByRole('button', {name: 'Articles view'}));
    await userEvent.click(screen.getByRole('button', {name: 'Sources view'}));
    await runReady();
    const before = list.count;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(list.count).toBeGreaterThan(before));
    await runReady();
    await settle();
    expect(pubmed.checks).toEqual([QUERY]);
  });
});

describe('what is said', () => {
  it('the line on what is sent stands under the row', async () => {
    start();
    await runReady();
    expect((await inPubmed()).getByText(/^Checking or running sends this text to PubMed/)).toBeInTheDocument();
  });

  it('the status is there before the count, and says it once', async () => {
    const protocol = protocolHolding();
    const pubmed = servePubmed();
    const release = pubmed.hold('check');
    serveSearches(() => []);
    serveStrategy(null);
    renderSearch(LIST_PATH, {protocol});
    const row = await inPubmed();
    const status = row.getByRole('status');
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    expect(status).toHaveTextContent('Checking...');
    release();
    await waitFor(() => expect(status).toHaveTextContent(/^812 records$/));
    expect(row.getByRole('status')).toBe(status);
  });

  it.each([
    ['refused', () => refusal(502, 'EXTERNAL_SERVICE_ERROR'), 'PubMed did not answer. Nothing was saved.'],
    ['lost', lostAnswer, 'The search may have been saved'],
    ['forbidden', () => refusal(403, 'Words of the server'), 'Words of the server'],
    ['missing', () => refusal(404, 'NOT_FOUND'), 'NOT_FOUND'],
  ])('a %s run is an alert', async (_, answer, message) => {
    const {runs} = start();
    const run = await runReady();
    runs.answer = answer;
    await userEvent.click(run);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(await pubmedRow()).toContainElement(alert);
    // No text for the box: the protocol keeps its own.
    await addSearch('Paste a PubMed query');
    expect(await box()).toHaveValue('');
  });

  it.each([
    ['Paste a PubMed query', 'Paste a PubMed query'],
    ['Log a search I already ran', 'Log a search I already ran'],
    ['Search ClinicalTrials.gov', 'Search ClinicalTrials.gov'],
  ])('a lost run stays said when "%s" opens its panel', async (opener, panel) => {
    const {runs} = start();
    const run = await runReady();
    runs.answer = lostAnswer;
    await userEvent.click(run);
    await screen.findByRole('alert');
    await addSearch(opener);
    expect(await screen.findByRole('region', {name: panel})).toBeInTheDocument();
    await settle();
    expect((await inPubmed()).getByRole('alert')).toHaveTextContent('The search may have been saved');
  });

  it('a lost run is over once a pasted query was saved', async () => {
    const {runs, storeRun} = start();
    const run = await runReady();
    runs.answer = lostAnswer;
    await userEvent.click(run);
    await screen.findByRole('alert');
    await addSearch('Paste a PubMed query');
    await userEvent.type(await box(), 'wheeze');
    await userEvent.click(screen.getByRole('button', {name: 'Check on PubMed'}));
    const panel = within(await screen.findByRole('region', {name: 'Paste a PubMed query'}));
    storeRun(newRow);
    await userEvent.click(await panel.findByRole('button', {name: /Run and import/}));
    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('nothing of the query is in a query key, the URL or storage', async () => {
    const urls: string[] = [];
    const {queryClient, runs} = start({working: strategy()});
    const log = ({request}: {request: Request}) => void urls.push(request.url);
    server.events.on('request:start', log);
    await userEvent.click(await runReady());
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
    server.events.removeListener('request:start', log);
    const keys = JSON.stringify(queryClient.getQueryCache().getAll().map((query) => query.queryKey));
    expect(keys).toContain('source-check');
    const stores = JSON.stringify([{...localStorage}, {...sessionStorage}]);
    for (const place of [keys, stores, decodeURIComponent(urls.join(' ')), decodeURIComponent(window.location.href)]) {
      for (const text of ['heart failure', 'readmission', 'asthma']) expect(place).not.toContain(text);
    }
  });

  it('the strategy in Search is different, and Open Search leads to it', async () => {
    start({working: strategy()});
    const line = await screen.findByText(DIFFERENT);
    expect(await pubmedRow()).not.toContainElement(line);
    await userEvent.click(screen.getByRole('button', {name: 'Open Search'}));
    expect(new URLSearchParams(window.location.search).get('protocolTab')).toBe('search');
  });

  it('equal but for line breaks at the ends says nothing', async () => {
    start({working: strategy(`\n${QUERY}\n`)});
    await runReady();
    expect(screen.queryByText(DIFFERENT)).toBeNull();
  });
});

it('a run saved without its import says so', async () => {
  const {storeRun} = start();
  const run = await runReady();
  storeRun({...newRow, imported: 0}, searchStarted({sync_run_id: null, import_status: 'failed'}));
  await userEvent.click(run);
  expect(await screen.findByText(/The search is saved, but its import did not/)).toBeInTheDocument();
});

it('a run whose request never leaves is told, and the run route is asked once', async () => {
  let sent = 0;
  start();
  server.use(
    http.post(RUN_URL, () => {
      sent += 1;
      return Response.error();
    }),
  );
  await userEvent.click(await runReady());
  expect(await screen.findByRole('alert')).toHaveTextContent('The search may have been saved');
  expect(sent).toBe(1);
});
