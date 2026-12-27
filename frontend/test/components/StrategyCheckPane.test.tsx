/** The pane beside the strategy: what PubMed says of it, its terms' counts and the run. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  checkRead,
  clickTwice,
  lostAnswer,
  refusal,
  renderSearch,
  RUN_URL,
  searchRow,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
  termCount,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {formatLocalDate} from '@/lib/format-date';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {SearchRow} from '@/services/searchService';

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const run = () => screen.getByRole('button', {name: /^(Run and import|Log it as zero)/});
const findRun = () => screen.findByRole('button', {name: /^(Run and import|Log it as zero)/});
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const row = (text: string) => screen.getByText(text, {selector: 'li > span'}).closest('li')!;

function start(document: StrategyDocument = textStrategy(), setUp?: (pubmed: ReturnType<typeof servePubmed>) => void) {
  const rows: SearchRow[] = [];
  const reads = serveSearches(() => rows);
  const api = serveStrategy(strategyRead(document));
  const pubmed = servePubmed();
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH);
  return {api, pubmed, reads, rows};
}

/** The run route: the search it saves appears in the list. `held` keeps its answer back. */
function serveRun(rows: SearchRow[], importStatus: 'pending' | 'failed' = 'pending', held?: Promise<void>) {
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.post(RUN_URL, async ({request}) => {
      sent.push((await request.json()) as Record<string, unknown>);
      await held;
      rows.push(searchRow({id: 'ran', source: 'pubmed', query_origin: 'run_here'}));
      const data = {search_id: 'ran', sync_run_id: 'r1', count: 812, import_status: importStatus};
      return HttpResponse.json({ok: true, data}, {status: 202});
    }),
  );
  return sent;
}

const IN_VIEW = '?tab=protocol&protocolTab=search';
/** The line in the pane that says how the last run ended. */
const outcome = (text: string | RegExp) => within(screen.getByRole('complementary')).findByText(text);

describe('StrategyCheckPane', () => {
  it('the count with its date', async () => {
    start();
    const said = await screen.findByText(`812 records on ${formatLocalDate(new Date().toISOString())}`);
    expect(said).toBeInTheDocument();
    // A pasted query has no concepts to speak of.
    expect(screen.getByRole('heading', {name: 'PubMed, your query'})).toBeInTheDocument();
    expect(screen.getByText('read by PubMed')).toBeInTheDocument();
    await press('Show the query');
    expect(screen.getByText('asthma', {selector: 'p'})).toBeInTheDocument();
  });

  describe('the query by concept', () => {
    const TWO: StrategyDocument = {
      ...(blocksStrategy() as BlocksStrategy),
      concepts: [
        {id: 'p', name: 'Adults', element: 'population', terms: [word('heart failure'), word('cardiac')]},
        {id: 'e', name: 'Empty', element: null, terms: []},
        {id: 'i', name: 'Marker', element: 'index_models', terms: [word('troponin')]},
      ],
    };
    const query = () => {
      const opened = screen.getByRole('button', {name: 'Show the query'}).getAttribute('aria-controls')!;
      return document.getElementById(opened)!.querySelector('p')!;
    };

    it('the query is cut by concept and its text is the server\'s', async () => {
      const {api} = start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().textContent).toBe(api.stored?.query_text);
      const parts = [...query().querySelectorAll('span')];
      expect(parts.map((part) => [part.textContent, part.dataset.n])).toEqual([
        ['("heart failure"[tiab] OR "cardiac"[tiab])', '1'],
        ['("troponin"[tiab])', '3'],
      ]);
      const drawn = ['border-b-2', 'box-decoration-clone', 'concept-number'];
      expect(parts[0]).toHaveClass('bg-pico-population-soft', 'border-pico-population', ...drawn);
      expect(parts[1]).toHaveClass('bg-pico-index-soft', 'border-pico-index', ...drawn);
    });

    it('the pane has one key', async () => {
      start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().querySelectorAll('span')).toHaveLength(2);
      expect(screen.queryByRole('list', {name: 'Concepts'})).toBeNull();
      const best = await screen.findByRole('button', {name: 'Best match'});
      await waitFor(() => expect(best).not.toHaveAttribute('aria-disabled', 'true'));
      await userEvent.click(best);
      expect(await screen.findAllByRole('list', {name: 'Concepts'})).toHaveLength(1);
      expect(query()).toBeInTheDocument();
    });

    it('a query that cannot be cut is shown plain', async () => {
      const text = '("heart failure"[tiab]) AND ("troponin"[tiab])';
      serveSearches(() => []);
      serveStrategy({...strategyRead(TWO), query_text: text});
      servePubmed();
      renderSearch(STRATEGY_PATH);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().textContent).toBe(text);
      expect(query().childNodes).toHaveLength(1);
      expect(query().querySelector('span')).toBeNull();
    });
  });

  it('nothing to check', async () => {
    const {pubmed} = start(blocksStrategy());
    expect(await screen.findByText('Add a term to see records.')).toBeInTheDocument();
    expect(pubmed.checks).toHaveLength(0);
  });

  it('a first term whose save failed is not "nothing to check", and reads as neither counting nor to count', async () => {
    const {api} = start(blocksStrategy());
    await screen.findByText('Add a term to see records.');
    api.next = {response: lostAnswer};
    const answer = api.hold();
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'asthma{Enter}');
    expect(within(row('asthma')).getByText('Counting...')).toBeInTheDocument();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    answer();
    await screen.findByText('Not saved');
    expect(screen.queryByText('Add a term to see records.')).toBeNull();
    expect(screen.queryByText('Counting...')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
    await press('Try again');
    expect(await within(row('asthma')).findByText('40')).toBeInTheDocument();
  });

  it('Count again waits until a count can start', async () => {
    const {api, pubmed} = start(blocksStrategy(word('asthma')), (p) => (p.countsFail = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await screen.findByRole('button', {name: 'Count again'})).toBeInTheDocument();
    api.next = {response: lostAnswer};
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'sepsis{Enter}');
    await screen.findByText('Not saved', {}, {timeout: 3000});
    expect(within(row('asthma')).getByText('Not counted')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
    pubmed.countsFail = null;
    await press('Try again');
    expect(await within(row('sepsis')).findByText('40')).toBeInTheDocument();
  });

  const seven = () => blocksStrategy(...Array.from({length: 7}, (_, n) => word(`term ${n + 1}`)));

  it.each([
    ['a failed term stops the counts, and the rest is not counted', 'failed', 1],
    ['a term over the quota does not: a later one may be known to the server already', 'not_counted', 2],
  ] as const)('%s', async (_, status, calls) => {
    const {pubmed} = start(seven(), (p) => {
      p.countOf = (term) => (term === 'term 5' ? termCount({status, count: null}) : termCount());
    });
    await waitFor(() => expect(row('term 7')).toHaveTextContent(status === 'failed' ? 'Not counted' : '40'));
    expect(row('term 5')).toHaveTextContent('Not counted');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(pubmed.counted).toHaveLength(calls);
  });

  it.each([
    ['Check again', textStrategy(), (p: ReturnType<typeof servePubmed>) => (p.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR'))],
    ['Count again', blocksStrategy(word('asthma')), (p: ReturnType<typeof servePubmed>) => (p.countsFail = () => refusal(429, 'X'))],
  ])('%s keeps the focus in the pane', async (name, document_, setUp) => {
    start(document_, setUp);
    const button = await screen.findByRole('button', {name});
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('complementary')).toHaveFocus();
  });

  it('after an edit the result is marked outdated until the new one', async () => {
    const {pubmed} = start();
    await screen.findByText(/^812 records on/);
    pubmed.answer = () => checkRead({count: 5});
    const answer = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    expect(screen.getByText('This result is about an earlier query.')).toBeInTheDocument();
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(screen.getByText('This result is about an earlier query.')).toBeInTheDocument();
    expect(screen.getByText(/^812 records on/)).toBeInTheDocument();
    answer();
    expect(await screen.findByText(/^5 records on/)).toBeInTheDocument();
    expect(screen.queryByText('This result is about an earlier query.')).toBeNull();
  });

  it('a check that fails keeps the last total', async () => {
    const {pubmed} = start();
    const pane = within(await screen.findByRole('complementary'));
    await pane.findByText(/^812 records on/);
    pubmed.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(await pane.findByText('Not checked: PubMed did not answer')).toBeInTheDocument();
    expect(pane.getByText(/^812 records on/).closest('.opacity-60')).not.toBeNull();
    expect(pane.getByText('This result is about an earlier query.')).toBeInTheDocument();
    expect(pane.queryByRole('button', {name: /^(Run and import|Log it as zero)/})).toBeNull();
    pubmed.answer = () => checkRead({count: 5});
    await press('Check again');
    expect(await pane.findByText(/^5 records on/)).toBeInTheDocument();
    expect(pane.queryByText('This result is about an earlier query.')).toBeNull();
  });

  it('while the total is asked it says Checking PubMed', async () => {
    const {pubmed} = start();
    const pane = within(await screen.findByRole('complementary'));
    await pane.findByText(/^812 records on/);
    const answer = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(pane.getByText('Checking PubMed')).toHaveRole('status');
    expect(pane.getByText(/^812 records on/).closest('.opacity-60')).not.toBeNull();
    answer();
    await waitFor(() => expect(pane.queryByText('Checking PubMed')).toBeNull());
    expect(pane.getByText(/^812 records on/).closest('.opacity-60')).toBeNull();
  });

  it('PubMed is down: it says so, and editing goes on', async () => {
    const {api, pubmed} = start(textStrategy(), (p) => (p.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR')));
    expect(await within(await screen.findByRole('complementary')).findByText('Not checked: PubMed did not answer')).toBeInTheDocument();
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    await waitFor(() => expect(pubmed.checks).toHaveLength(2));
    pubmed.answer = () => checkRead();
    await userEvent.click(await screen.findByRole('button', {name: 'Check again'}));
    expect(await screen.findByText(/^812 records on/)).toBeInTheDocument();
  });

  it('too many checks: try again in a minute', async () => {
    start(textStrategy(), (p) => (p.answer = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await within(await screen.findByRole('complementary')).findByText('Too many requests. Try again in a minute.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Check again'})).toBeInTheDocument();
  });

  const outside = (text: string) => (p: ReturnType<typeof servePubmed>) =>
    (p.countOf = (term) => (term === text ? termCount({count: 0, skipped: true}) : termCount()));

  it('a phrase outside the index is labelled, and Match nearby words replaces it', async () => {
    const {api} = start(blocksStrategy(word('old heart'), word('sepsis')), outside('old heart'));
    expect(await screen.findByText("Not in PubMed's phrase index")).toBeInTheDocument();
    const phrase = within(row('old heart'));
    expect(phrase.getByText('PubMed leaves this phrase out of the query without a word.')).toBeInTheDocument();
    expect(within(row('sepsis')).getByText('40')).toBeInTheDocument();
    await userEvent.click(phrase.getByRole('button', {name: 'Match nearby words'}));
    expect(phrase.getByRole('button', {name: 'Options for old heart'})).toHaveFocus();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({concepts: [{terms: [{kind: 'nearby', text: 'old heart'}, {}]}]});
  });

  it('Remove takes the phrase out', async () => {
    const {api} = start(blocksStrategy(word('old heart'), word('sepsis')), outside('old heart'));
    await screen.findByText("Not in PubMed's phrase index");
    await userEvent.click(within(row('old heart')).getByRole('button', {name: 'Remove'}));
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({concepts: [{terms: [{text: 'sepsis'}]}]});
  });

  it.each([
    ['a one-word term', 'sepsis'],
    ['a phrase with a wildcard', 'heart fail*'],
  ])('%s outside the index offers only Remove', async (_, text) => {
    start(blocksStrategy(word(text)), outside(text));
    await screen.findByText("Not in PubMed's phrase index");
    expect(screen.getByRole('button', {name: 'Remove'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Match nearby words'})).toBeNull();
  });

  it('a heading PubMed does not know says so', async () => {
    const heading = {kind: 'mesh', heading: 'Heart Failurez', descriptor: 'D000001', narrower: true} as const;
    start(blocksStrategy(heading), outside('Heart Failurez'));
    expect(await screen.findByText('PubMed does not know this heading')).toBeInTheDocument();
    expect(screen.queryByText("Not in PubMed's phrase index")).toBeNull();
  });

  it('a term not counted is marked, never zero', async () => {
    const {pubmed} = start(blocksStrategy(word('asthma'), word('sepsis')), (p) => {
      p.countOf = (term) => (term === 'sepsis' ? termCount({status: 'not_counted', count: null}) : termCount());
    });
    expect(await within(await waitFor(() => row('sepsis'))).findByText('Not counted')).toBeInTheDocument();
    expect(within(row('sepsis')).queryByText('0')).toBeNull();
    pubmed.countOf = () => termCount({count: 7});
    await press('Count again');
    expect(await within(row('sepsis')).findByText('7')).toBeInTheDocument();
    expect(pubmed.counted).toEqual([['asthma', 'sepsis'], ['sepsis']]);
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  });

  it('a counts call that fails marks its terms', async () => {
    start(blocksStrategy(word('asthma')), (p) => (p.countsFail = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await screen.findByText('Not counted')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Count again'})).toBeInTheDocument();
  });

  it('above 9,999 the count is shown and Run is closed with the reason', async () => {
    start(textStrategy(), (p) => (p.answer = () => checkRead({count: 23_713})));
    expect(await screen.findByText(/^23,713 records on/)).toBeInTheDocument();
    expect(run()).toBeDisabled();
    expect(run()).toHaveAccessibleDescription(/PubMed found 23,713 records\. One search can bring in 9,999\./);
    expect(screen.getAllByText(/23,713 records\. One|Too many records/)).toHaveLength(1);
  });

  it('Run is closed while an edit is not saved or not checked', async () => {
    const {pubmed} = start();
    expect(await findRun()).toBeEnabled();
    const answer = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    expect(run()).toBeDisabled();
    expect(run()).toHaveAccessibleDescription('Save your changes first.');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(run()).toBeDisabled();
    expect(run()).toHaveAccessibleDescription('Wait for the check of this query.');
    answer();
    await waitFor(() => expect(run()).toBeEnabled());
  });

  it('Run sends the version, stays in the view and says Search saved', async () => {
    const {rows} = start();
    const sent = serveRun(rows);
    await userEvent.click(await findRun());
    expect(await outcome('Search saved')).toHaveRole('status');
    expect(window.location.search).toBe(IN_VIEW);
    expect(sent).toEqual([expect.objectContaining({query_text: 'asthma', strategy_version: 1})]);
    expect(screen.queryByText(/its import did not start/)).toBeNull();
  });

  it('a run whose import did not start says in the pane that the search is saved', async () => {
    const {rows} = start();
    serveRun(rows, 'failed');
    await userEvent.click(await findRun());
    expect(await outcome(/The search is saved, but its import did not start/)).toHaveRole('status');
    expect(screen.queryByText('Search saved')).toBeNull();
    await press('Go to Sources');
    expect(await screen.findByRole('region', {name: 'Databases'})).toBeInTheDocument();
  });

  it('Run is closed while the query box has a text that was not saved', async () => {
    start();
    await findRun();
    await userEvent.clear(box());
    expect(run()).toBeDisabled();
    expect(run()).toHaveAccessibleDescription('Save your changes first.');
  });

  it('two presses make one run', async () => {
    const {rows} = start();
    const sent = serveRun(rows);
    await clickTwice(await findRun());
    await outcome('Search saved');
    expect(window.location.search).toBe(IN_VIEW);
    expect(sent).toHaveLength(1);
  });

  it('a lost answer says the search may have been saved', async () => {
    const {reads} = start();
    server.use(http.post(RUN_URL, () => lostAnswer()));
    await userEvent.click(await findRun());
    expect(await screen.findByRole('alert')).toHaveTextContent('The search may have been saved');
    expect(window.location.search).toBe(IN_VIEW);
    expect(screen.queryByText('Search saved')).toBeNull();
    // Where the person looks for it reads the list again.
    const before = reads.count;
    await press('Sources view');
    await waitFor(() => expect(reads.count).toBeGreaterThan(before));
  });

  it('a strategy changed meanwhile, by whoever it was: nothing was run, and the new version is loaded', async () => {
    const {api, pubmed} = start();
    server.use(http.post(RUN_URL, () => refusal(409, 'STRATEGY_CHANGED')));
    await findRun();
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await userEvent.click(run());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The strategy changed before this run. Nothing was run.',
    );
    await waitFor(() => expect(box()).toHaveValue('theirs'));
    await waitFor(() => expect(pubmed.checks).toEqual(['asthma', 'theirs']));
    await act(() => Promise.resolve());
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was run.');
  });

  /** A run whose answer is kept back, and a query edited while it is. */
  async function editDuringRun(serve: (held: Promise<void>) => void) {
    let answer = () => {};
    serve(new Promise<void>((resolve) => (answer = resolve)));
    await userEvent.click(await findRun());
    await userEvent.type(box(), ' more');
    return () => answer();
  }

  it.each([
    ['pending', 'Search saved'],
    ['failed', /The search is saved, but its import did not start/],
  ] as const)('an edit during a run keeps its outcome: import %s', async (importStatus, said) => {
    const {api, rows} = start();
    const answer = await editDuringRun((held) => serveRun(rows, importStatus, held));
    answer();
    expect(await outcome(said)).toBeVisible();
    expect(window.location.search).toBe(IN_VIEW);
    await waitFor(() => expect(api.puts.map((put) => put.document)).toEqual([textStrategy('asthma more')]), {
      timeout: 3000,
    });
    expect(await outcome(said)).toBeVisible();
  });

  it('a refusal that arrives after an edit is said, until the edit after the next save', async () => {
    const {api} = start();
    const answer = await editDuringRun((held) =>
      server.use(
        http.post(RUN_URL, async () => {
          await held;
          return refusal(409, 'STRATEGY_CHANGED');
        }),
      ),
    );
    const reads = api.gets;
    answer();
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was run.');
    await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
    // Still the same spell of typing.
    await userEvent.type(box(), ' text');
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was run.');
    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument(), {timeout: 3000});
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await userEvent.type(box(), ' again');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a run stays busy, and Start over closed, through an edit that is saved and checked', async () => {
    const {pubmed, rows} = start();
    let sent: unknown[] = [];
    const answer = await editDuringRun((held) => (sent = serveRun(rows, 'pending', held)));
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    const button = await screen.findByRole('button', {name: 'Running...'});
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', {name: 'Start over'})).toBeDisabled();
    await userEvent.click(button);
    expect(sent).toHaveLength(1);
    answer();
    await outcome('Search saved');
    expect(window.location.search).toBe(IN_VIEW);
  });

  it('the PubMed notice names showing records', async () => {
    start();
    expect(screen.queryByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toBeNull();
    expect(await screen.findByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toBeInTheDocument();
    expect(screen.getByText(/Checking, showing records or running sends this text to PubMed/)).toBeInTheDocument();
    expect(screen.getByText(/Data from PubMed/)).toBeInTheDocument();
  });

  it('a strategy in blocks is titled by its concepts, and split by a limit of dates', async () => {
    start(blocksStrategy(word('asthma')), (p) => (p.answer = () => checkRead({count: 23_713})));
    expect(await screen.findByText(/^23,713 records on/)).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'PubMed, all concepts together'})).toBeInTheDocument();
    expect(run()).toHaveAccessibleDescription(/Add a limit of publication dates and run each period in turn\./);
    expect(screen.queryByText(/\[dp\]/)).toBeNull();
  });

  it('a run refused as too large says the same of a strategy in blocks', async () => {
    start(blocksStrategy(word('asthma')));
    server.use(
      http.post(RUN_URL, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'SEARCH_TOO_LARGE', message: 'x', details: {count: 10_000, limit: 9999}}},
          {status: 422},
        ),
      ),
    );
    await userEvent.click(await findRun());
    expect(await screen.findByRole('alert')).toHaveTextContent(/limit of publication dates/);
    expect(screen.getByRole('alert')).not.toHaveTextContent('[dp]');
  });

  const dated = (): StrategyDocument => {
    const document = blocksStrategy(word('asthma')) as Extract<StrategyDocument, {mode: 'blocks'}>;
    const dates = {from_date: '2000-01-01', to_date: null, reason: 'Since then'};
    return {...document, limits: {languages: null, types: null, humans: null, dates}};
  };
  const REPLACE_DATES = 'Remove the limit of publication dates, add one with a shorter period, and run each period in turn.';

  it('with a limit of dates in place, a count too large says to replace it', async () => {
    start(dated(), (p) => (p.answer = () => checkRead({count: 23_713})));
    expect(await screen.findByText(REPLACE_DATES)).toBeInTheDocument();
    expect(run()).toHaveAccessibleDescription(new RegExp(REPLACE_DATES));
    expect(screen.queryByText(/^Add a limit of publication dates/)).toBeNull();
  });

  it('with a limit of dates in place, a run refused as too large says the same', async () => {
    start(dated());
    server.use(
      http.post(RUN_URL, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'SEARCH_TOO_LARGE', message: 'x', details: {count: 10_000, limit: 9999}}},
          {status: 422},
        ),
      ),
    );
    await userEvent.click(await findRun());
    expect(await screen.findByRole('alert')).toHaveTextContent(REPLACE_DATES);
  });

  it.each([403, 404])('a run refused with %i says why in the words of the server', async (status) => {
    start();
    server.use(
      http.post(RUN_URL, () =>
        HttpResponse.json({ok: false, error: {code: 'REFUSED', message: 'Reviewer role required'}}, {status}),
      ),
    );
    await userEvent.click(await findRun());
    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
  });

  it('a refused run is not left on a page that became read-only', async () => {
    let canReview = true;
    serveSearches(() => []);
    serveStrategy(strategyRead());
    server.use(
      http.get(STRATEGY_URL, () =>
        HttpResponse.json({
          ok: true,
          data: {strategy: strategyRead(), concepts: [], keywords: [], can_review: canReview},
        }),
      ),
      http.post(RUN_URL, () => {
        canReview = false;
        return HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Reviewer role required'}}, {status: 403});
      }),
    );
    servePubmed();
    renderSearch(STRATEGY_PATH);
    await userEvent.click(await findRun());
    expect(await screen.findByText(/You can read the strategy/)).toBeInTheDocument();
    await act(() => Promise.resolve());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Reviewer role required')).toBeNull();
  });

  it('in two columns the pane is never taller than the view, and scrolls by itself', async () => {
    start();
    expect(await screen.findByRole('complementary')).toHaveClass(
      '@[56rem]/strategy:max-h-[calc(100cqh-1rem)]',
      '@[56rem]/strategy:overflow-y-auto',
    );
  });
});
