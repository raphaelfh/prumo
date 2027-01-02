/** Sources shows one row per source: planned, searched, and what is folded under it. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  addSearch,
  lostAnswer,
  protocolNaming,
  refusal,
  renderSearch,
  searchRow as row,
  serveSearches as serve,
  serveStrategy,
  SEARCHES_URL,
  STRATEGY_URL,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import type {SearchRow} from '@/services/searchService';

const LOG = 'Log a search';
const REGISTER = 'Search ClinicalTrials.gov';
const WITHDRAWN = {withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia'};

const region = (name: string) => screen.findByRole('region', {name});
/** The row of a source: the item of the group's own list. */
async function sourceRow(group: string, name: string): Promise<HTMLElement> {
  const list = within(await region(group)).getAllByRole('list')[0];
  const items = [...list.children] as HTMLElement[];
  return items.find((item) => within(item).queryAllByText(name).length > 0)!;
}
const inRow = async (group: string, name: string) => within(await sourceRow(group, name));

function start(searches: SearchRow[] = [], databases: string[] = [], canReview = true) {
  serve(() => searches, canReview);
  serveStrategy(null, {canReview});
  const protocol = protocolNaming(...databases);
  renderSearch(undefined, {protocol});
  return protocol;
}

describe('one row per source', () => {
  it('planned databases show with their words and action', async () => {
    start([row({id: 'done', source: 'scopus'})], ['MEDLINE (via PubMed)', 'PubMed', 'Embase', 'IEEE Xplore', 'Scopus']);
    await screen.findByText('IEEE Xplore');
    const list = within(await region('Databases')).getAllByRole('list')[0];
    expect(list.children).toHaveLength(4);

    const pubmed = await inRow('Databases', 'PubMed');
    expect(pubmed.getByText('Planned')).toBeInTheDocument();
    expect(pubmed.getAllByRole('button').map((one) => one.textContent)).toEqual(['Build a search']);
    for (const name of ['Embase', 'IEEE Xplore']) {
      const planned = await inRow('Databases', name);
      expect(planned.getByText('Planned · needs its own query')).toBeInTheDocument();
      expect(planned.getAllByRole('button').map((one) => one.textContent)).toEqual([LOG]);
    }
    const scopus = await inRow('Databases', 'Scopus');
    expect(scopus.getByText('812 imported')).toBeInTheDocument();
    expect(scopus.queryByText(/^Planned/)).toBeNull();
    // Something is planned: this is no empty project.
    expect(screen.queryByText('No search yet')).toBeNull();
  });

  it('with no search and something planned there is no empty state, and the header has Add', async () => {
    start([], ['Embase']);
    await sourceRow('Registers', 'WHO ICTRP');
    expect(await inRow('Databases', 'Embase')).toBeTruthy();
    expect(screen.queryByText('No search yet')).toBeNull();
    expect(within(screen.getByRole('banner')).getByRole('button', {name: 'Add files or log a search'})).toBeVisible();
  });

  it.each([
    ['Embase', 'Databases', 'Embase', 'Embase', null],
    ['ICTRP', 'Registers', 'WHO ICTRP', 'ICTRP', null],
    ['IEEE Xplore', 'Databases', 'IEEE Xplore', 'Other', 'IEEE Xplore'],
  ])('Log a search opens the form with %s chosen', async (_case, group, name, chosen, label) => {
    start([], ['Embase', 'IEEE Xplore']);
    await region('Databases');
    await userEvent.click((await inRow(group, name)).getByRole('button', {name: LOG}));
    const panel = within(await region('Log a search I already ran'));
    expect(panel.getByRole('combobox', {name: 'Where the references came from'})).toHaveTextContent(chosen);
    if (label) {
      expect(panel.getByRole('textbox', {name: 'Name of the source'})).toHaveValue(label);
      expect(panel.getByRole('combobox', {name: 'Kind'})).toHaveTextContent('Database');
    }
  });

  it('the ClinicalTrials.gov row has its button, searched or not', async () => {
    let searches: SearchRow[] = [];
    serve(() => searches);
    serveStrategy(null);
    const {unmount} = renderSearch();
    const waiting = await inRow('Registers', 'ClinicalTrials.gov');
    expect(waiting.getByText('Not searched')).toBeInTheDocument();
    await userEvent.click(waiting.getByRole('button', {name: REGISTER}));
    expect(await screen.findByRole('heading', {name: REGISTER})).toBeInTheDocument();
    unmount();

    searches = [row({id: 'reg', source: 'clinicaltrials', kind: 'register'})];
    renderSearch();
    const searched = await inRow('Registers', 'ClinicalTrials.gov');
    expect(searched.queryByText('Not searched')).toBeNull();
    expect(searched.getByRole('button', {name: REGISTER})).toBeVisible();
  });

  it('a viewer reads the rows without an action', async () => {
    start([row({}), row({id: 'reg', source: 'clinicaltrials', kind: 'register'})], ['Embase', 'Scopus', 'PubMed'], false);
    expect((await inRow('Databases', 'Scopus')).getByText('Planned · needs its own query')).toBeInTheDocument();
    expect((await inRow('Databases', 'PubMed')).getByText('Planned')).toBeInTheDocument();
    expect((await inRow('Registers', 'WHO ICTRP')).getByText('Not searched')).toBeInTheDocument();
    const buttons = ['Databases', 'Registers'].flatMap((name) =>
      within(screen.getByRole('region', {name})).getAllByRole('button').map((one) => one.textContent),
    );
    expect(buttons).toEqual(['Show the query', 'Show the query']);
    expect(screen.getByText(/Only reviewers and managers/)).toBeInTheDocument();
  });

  it.each([true, false])('the two registers say how they are searched only to who may search: %s', async (canReview) => {
    start([], [], canReview);
    await sourceRow('Registers', 'WHO ICTRP');
    for (const line of ['Search it here, with whole words only.', 'Search on their site, then log it here.']) {
      expect(screen.queryByText(line) !== null, line).toBe(canReview);
    }
  });

  it('WHO ICTRP keeps its name and Log a search after a run, beside the menu of the run', async () => {
    start([row({id: 'ictrp', source: 'ictrp', kind: 'register', query_text: 'asthma'})]);
    const ictrp = await inRow('Registers', 'WHO ICTRP');
    expect(ictrp.getByRole('button', {name: 'More actions'})).toHaveAccessibleDescription('WHO ICTRP Dec 1, 2026');
    const log = ictrp.getByRole('button', {name: LOG});
    expect(log).toHaveAccessibleDescription('WHO ICTRP');
    await userEvent.click(log);
    const panel = within(await region('Log a search I already ran'));
    expect(panel.getByRole('combobox', {name: 'Where the references came from'})).toHaveTextContent('ICTRP');
    // Another search, not the one on the row.
    expect(panel.getByRole('textbox', {name: 'The query, as you ran it'})).toHaveValue('');
  });

  it('a viewer gets no Log a search on a searched WHO ICTRP', async () => {
    start([row({id: 'ictrp', source: 'ictrp', kind: 'register'})], [], false);
    expect((await inRow('Registers', 'WHO ICTRP')).queryByRole('button', {name: LOG})).toBeNull();
  });

  it.each([
    ['the strategy', 'answers'],
    ['the resolver', 'answers'],
    ['the resolver', 'fails'],
  ])('the empty state is unseen until both are read; last, %s %s', async (last, how) => {
    serve(() => []);
    serveStrategy(null);
    const protocol = protocolNaming();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    if (last === 'the resolver') {
      protocol.query.hold = gate;
      if (how === 'fails') protocol.query.fail = lostAnswer;
    } else {
      const page = {strategy: null, concepts: [], keywords: [], can_review: true};
      server.use(
        http.get(STRATEGY_URL, async () => {
          await gate;
          return HttpResponse.json({ok: true, data: page});
        }),
      );
    }
    renderSearch(undefined, {protocol});
    const empty = (await screen.findByText('No search yet')).parentElement!;
    await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(empty).toHaveClass('invisible');
    release();
    await waitFor(() => expect(empty).not.toHaveClass('invisible'));
    expect(empty).toBeInTheDocument();
  });

  it('no such protocol: the list works, nothing is planned and it is asked once', async () => {
    serve(() => []);
    serveStrategy(null);
    const protocol = protocolNaming('Embase');
    protocol.query.fail = () => refusal(404, 'NOT_FOUND');
    renderSearch(undefined, {protocol});
    expect(await screen.findByText('No search yet')).toBeVisible();
    await waitFor(() => expect(protocol.query.gets).toBe(1));
    expect(screen.queryByRole('region', {name: 'Databases'})).toBeNull();
    expect(await inRow('Registers', 'WHO ICTRP')).toBeTruthy();
  });

  it('while the resolver fails the searches stay on screen', async () => {
    serve(() => [row({})]);
    serveStrategy(null);
    const protocol = protocolNaming('Scopus');
    protocol.query.fail = lostAnswer;
    renderSearch(undefined, {protocol});
    // Asked once more after a failure.
    await waitFor(() => expect(protocol.query.gets).toBe(2), {timeout: 3000});
    expect((await inRow('Databases', 'Embase')).getByText('812 imported')).toBeInTheDocument();
    expect(screen.queryByText('Scopus')).toBeNull();
  });

  it('the rows never wait for the resolver', async () => {
    serve(() => [row({})]);
    serveStrategy(null);
    const protocol = protocolNaming('Scopus');
    let answer = () => {};
    protocol.query.hold = new Promise<void>((resolve) => (answer = resolve));
    renderSearch(undefined, {protocol});
    await sourceRow('Databases', 'Embase');
    expect(screen.queryByText('Scopus')).toBeNull();
    await act(async () => answer());
    expect(await screen.findByText('Scopus')).toBeInTheDocument();
  });
});

describe('what is folded under a source', () => {
  const OTHERS = '2 other runs, also counted in PRISMA';
  const GONE = '1 withdrawn run, no longer reported as a source';
  const many = () => [
    row({id: 'newest', searched_on: '2026-12-20', query_text: 'newest query'}),
    row({id: 'middle', searched_on: '2026-11-10', query_text: 'middle query'}),
    row({id: 'oldest', searched_on: '2026-10-05', query_text: 'oldest query'}),
    row({id: 'gone', searched_on: '2026-12-21', ...WITHDRAWN}),
  ];
  const shown = () => [...document.querySelectorAll('[data-search-id]')].map((one) => one.getAttribute('data-search-id'));

  it('2 other runs fold, and the words say they are counted', async () => {
    start(many());
    await region('Databases');
    expect(shown()).toEqual(['newest']);
    await userEvent.click(screen.getByRole('button', {name: OTHERS}));
    expect(shown()).toEqual(['newest', 'middle', 'oldest']);
  });

  it('one other run is said in the singular', async () => {
    start(many().slice(0, 2));
    expect(await screen.findByRole('button', {name: '1 other run, also counted in PRISMA'})).toBeInTheDocument();
  });

  it('withdrawn runs are said to be no longer reported as a source', async () => {
    start([...many(), row({id: 'only', source: 'scopus', ...WITHDRAWN})], ['Scopus']);
    await screen.findByText('Planned · needs its own query');
    const embase = await inRow('Databases', 'Embase');
    await userEvent.click(embase.getByRole('button', {name: GONE}));
    expect(embase.getByText('Withdrawn by Bia on Dec 10, 2026')).toBeInTheDocument();
    // Only withdrawn: planned again, with the run under it.
    const scopus = await inRow('Databases', 'Scopus');
    expect(scopus.getByRole('button', {name: LOG})).toBeInTheDocument();
    await userEvent.click(scopus.getByRole('button', {name: GONE}));
    expect(scopus.getByText('Withdrawn by Bia on Dec 10, 2026')).toBeInTheDocument();
  });

  it('two withdrawn runs of a source nobody planned stand under its name', async () => {
    start([row({id: 'a', ...WITHDRAWN}), row({id: 'b', ...WITHDRAWN})]);
    const embase = await inRow('Databases', 'Embase');
    expect(embase.getAllByRole('button').map((one) => one.textContent)).toEqual(['2 withdrawn runs, no longer reported as a source']);
  });

  it('an earlier run that did not import all is said on the row', async () => {
    const failed = {sync_run_id: 'r', status: 'failed', error_code: null, done: 1, total: 9, can_retry: true} as const;
    start([row({}), row({id: 'old', searched_on: '2026-10-01', import_run: failed})]);
    expect(await screen.findByText('An earlier run did not import all its records.')).toBeInTheDocument();
  });

  it('a run saved with an older date opens its fold and takes the focus', async () => {
    const searches = [row({id: 'newest', searched_on: '2026-12-20'})];
    start(searches);
    server.use(
      http.post(SEARCHES_URL, () => {
        const saved = row({id: 'new', searched_on: '2026-10-01', reported_count: 0, imported: 0});
        searches.push(saved);
        return HttpResponse.json({ok: true, data: saved}, {status: 201});
      }),
    );
    await region('Databases');
    await addSearch('Log a search I already ran');
    const panel = within(await region('Log a search I already ran'));
    await userEvent.click(panel.getByRole('combobox', {name: 'Where the references came from'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Embase'}));
    fireEvent.change(panel.getByLabelText('Date of the search'), {target: {value: '2026-10-01'}});
    await userEvent.click(panel.getByRole('checkbox', {name: 'I did not keep it'}));
    await userEvent.click(panel.getByRole('radio', {name: 'It found nothing'}));
    await userEvent.click(panel.getByRole('button', {name: 'Log the search'}));

    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).toHaveFocus());
    const fold = screen.getByRole('button', {name: '1 other run, also counted in PRISMA'});
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    // It opened itself once: the person can close it.
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
  });

  it('an open button is in the text colour: muted grey is too weak on its fill', async () => {
    start(many().slice(0, 2));
    const embase = await inRow('Databases', 'Embase');
    for (const name of ['1 other run, also counted in PRISMA', 'Show the query']) {
      const button = embase.getAllByRole('button', {name})[0];
      await userEvent.click(button);
      expect(button).toHaveAttribute('data-state', 'open');
      expect(button).toHaveClass('data-[state=open]:text-foreground');
    }
  });

  it('both folds say whether they are open, and name their list', async () => {
    start(many());
    for (const [name, count] of [[OTHERS, 2], [GONE, 1]] as const) {
      const fold = await screen.findByRole('button', {name});
      expect(fold).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('list', {name})).toBeNull();
      await userEvent.click(fold);
      expect(fold).toHaveAttribute('aria-expanded', 'true');
      expect(within(screen.getByRole('list', {name})).getAllByRole('listitem')).toHaveLength(count);
    }
  });
});

describe('the state of a source', () => {
  const run = (over: Partial<NonNullable<SearchRow['import_run']>>): SearchRow['import_run'] => ({
    sync_run_id: 'r',
    status: 'completed',
    error_code: null,
    done: 1200,
    total: 4310,
    can_retry: false,
    ...over,
  });
  const failed = run({status: 'failed', can_retry: true});
  /** The pill around the words: they are one text node, so `getByText` finds them whole. */
  const pillOf = (words: HTMLElement) => words.closest<HTMLElement>('.rounded-md')!;
  const icons = (element: Element) => element.querySelectorAll('svg[aria-hidden="true"]');

  it.each<[string, SearchRow[], string, string, string, string, string]>([
    ['planned', [], 'Databases', 'Embase', 'Planned · needs its own query', 'bg-info/10', 'text-info'],
    ["PubMed's plan", [], 'Databases', 'PubMed', 'Planned', 'bg-info/10', 'text-info'],
    ['importing', [row({import_run: run({status: 'running'})})], 'Databases', 'Embase', 'Importing 1,200 of 4,310', 'bg-info/10', 'text-info'],
    ['all imported', [row({})], 'Databases', 'Embase', '812 imported', 'bg-success/10', 'text-success'],
    ['part', [row({imported: 500})], 'Databases', 'Embase', '500 of 812 imported', 'bg-warning/10', 'text-warning'],
    ['failed', [row({import_run: failed})], 'Databases', 'Embase', 'The import stopped at 1,200 of 4,310', 'bg-destructive-text/10', 'text-destructive'],
    ['not searched', [], 'Registers', 'WHO ICTRP', 'Not searched', 'bg-muted', 'text-muted-foreground'],
  ])('each state has icon, words and tint: %s', async (_case, searches, group, name, words, tint, colour) => {
    start(searches, ['Embase', 'PubMed']);
    await region('Databases');
    const pill = pillOf((await inRow(group, name)).getByText(words));
    expect(pill).toHaveClass(tint, 'text-foreground');
    expect(pill).toHaveTextContent(words);
    expect(icons(pill)).toHaveLength(1);
    expect(icons(pill)[0]).toHaveClass(colour, 'shrink-0');
    // It says the state, it does not move.
    expect(icons(pill)[0].getAttribute('class')).not.toMatch(/animate-/);
  });

  it('a note stays under the pill, on the page', async () => {
    start([row({refused: 1})]);
    const words = await screen.findByText('812 imported');
    const note = screen.getByText('1 record was refused');
    expect(pillOf(words)).toHaveClass('bg-warning/10');
    expect(pillOf(words)).not.toContainElement(note);
    expect(note).toHaveClass('text-muted-foreground');
  });

  it('a withdrawn run has no colour', async () => {
    start([row({...WITHDRAWN})]);
    await userEvent.click(await screen.findByRole('button', {name: '1 withdrawn run, no longer reported as a source'}));
    const pill = pillOf(screen.getByText('Withdrawn by Bia on Dec 10, 2026'));
    expect(pill).toHaveClass('bg-muted', 'text-foreground');
    expect(pill.outerHTML).not.toMatch(/(bg|text)-(info|success|warning|destructive)/);
    const run = document.querySelector<HTMLElement>('[data-search-id]')!;
    expect(within(run).getByText('Embase').closest('s')).not.toBeNull();
  });

  it('an earlier unfinished run shows its line with the warning icon', async () => {
    start([row({}), row({id: 'old', searched_on: '2026-10-01', import_run: failed})]);
    const line = (await screen.findByText('An earlier run did not import all its records.')).closest('p')!;
    expect(icons(line)).toHaveLength(1);
    expect(icons(line)[0]).toHaveClass('text-warning');
    expect(line.outerHTML).not.toMatch(/bg-warning/);
    expect(line.closest('[class*="bg-warning"]')).toBeNull();
    expect(pillOf(screen.getByText('812 imported'))).toHaveClass('bg-success/10');
  });
});

describe('buttons of the same name', () => {
  it('two planned rows: each Log a search is described by its own source', async () => {
    start([], ['Embase', 'IEEE Xplore']);
    await region('Databases');
    for (const [group, name] of [['Databases', 'Embase'], ['Databases', 'IEEE Xplore'], ['Registers', 'WHO ICTRP']]) {
      expect((await inRow(group, name)).getByRole('button', {name: LOG})).toHaveAccessibleDescription(name);
    }
  });

  it("a run's buttons are described by its source and its date, a fold by its source", async () => {
    start([
      row({id: 'new', source: 'pubmed', query_text: 'asthma', searched_on: '2026-12-20', can_change: true}),
      row({id: 'old', source: 'pubmed', searched_on: '2026-10-05', can_change: true}),
    ]);
    const fold = await screen.findByRole('button', {name: '1 other run, also counted in PRISMA'});
    expect(fold).toHaveAccessibleDescription('PubMed');
    await userEvent.click(fold);
    const run = (id: string) => within(document.querySelector<HTMLElement>(`[data-search-id="${id}"]`)!);
    for (const name of ['Show the query', 'More actions']) {
      expect(run('new').getByRole('button', {name}), name).toHaveAccessibleDescription('PubMed Dec 20, 2026');
    }
    expect(run('old').getByRole('button', {name: 'More actions'})).toHaveAccessibleDescription('PubMed Oct 5, 2026');
  });
});
