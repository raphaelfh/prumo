import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {focusManager} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  renderSearch,
  RUN_URL,
  searchRow as row,
  servePubmed,
  serveSearches as serve,
  serveStrategy,
  SEARCHES_URL as URL,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const rows = (group: string) =>
  within(screen.getByRole('region', {name: group}))
    .getAllByRole('listitem')
    .filter((item) => item.hasAttribute('data-search-id'));
const ids = (group: string) => rows(group).map((item) => item.getAttribute('data-search-id'));

afterEach(() => vi.useRealTimers());

describe('SearchSection', () => {
  it('shows skeleton rows, then both groups, newest first', async () => {
    serve(() => [
      row({id: 'old', searched_on: '2026-10-01'}),
      row({id: 'reg', source: 'ictrp', kind: 'register', imported: 0, reported_count: 0}),
      row({id: 'new', source: 'pubmed', searched_on: '2026-12-20'}),
    ]);
    renderSearch();
    expect(screen.getByTestId('search-list-skeleton')).toBeInTheDocument();

    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByTestId('search-list-skeleton')).toBeNull();
    expect(ids('Databases')).toEqual(['new', 'old']);
    expect(ids('Registers')).toEqual(['reg']);
    const first = within(rows('Databases')[0]);
    expect(first.getByText('PubMed')).toBeInTheDocument();
    expect(first.getByText('Dec 20, 2026')).toBeInTheDocument();
    expect(first.getByText('812 found')).toBeInTheDocument();
    expect(first.getByText('812 imported')).toBeInTheDocument();
    expect(first.getByRole('button', {name: 'Show the query'})).toBeInTheDocument();
  });

  it('says there is no search yet', async () => {
    serve(() => []);
    renderSearch();
    expect(await screen.findByText('No search yet')).toBeInTheDocument();
    expect(screen.getByText(/Every search is kept here/)).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('an empty project offers Build a search, and ?tab=search opens Sources', async () => {
    serve(() => []);
    renderSearch();
    await screen.findByText('No search yet');
    expect(screen.getByRole('button', {name: 'Build a search'})).toBeVisible();
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
  });

  it('a failed read offers to try again', async () => {
    server.use(
      http.get(URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
    );
    renderSearch();
    expect(await screen.findByText('Could not load the searches')).toBeInTheDocument();
    serve(() => [row({})]);
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('region', {name: 'Databases'})).toBeInTheDocument();
  });

  it('a viewer reads the rows, is told why, and gets no write control', async () => {
    serve(() => [row({})], false);
    renderSearch();
    expect(await screen.findByText(/Only reviewers and managers/)).toBeInTheDocument();
    expect(rows('Databases')).toHaveLength(1);
    const section = screen.getByText(/Only reviewers and managers/).parentElement!;
    expect(within(section).getAllByRole('button').map((button) => button.textContent)).toEqual(['Show the query']);
  });

  it('a reviewer is not told they can only read', async () => {
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByText(/Only reviewers and managers/)).toBeNull();
  });

  it('a withdrawn search is struck and says who and when', async () => {
    serve(() => [row({withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia'})]);
    renderSearch();
    expect(await screen.findByText('Withdrawn by Bia on Dec 10, 2026')).toBeInTheDocument();
    expect(screen.getByText('Embase').closest('s')).not.toBeNull();
  });

  it('dates the last search of a source on its newest live row only', async () => {
    serve(() => [
      row({id: 'withdrawn', searched_on: '2026-12-20', withdrawn_at: '2026-12-21T12:00:00Z'}),
      row({id: 'newest', searched_on: '2026-12-01'}),
      row({id: 'older', searched_on: '2026-09-01'}),
      row({id: 'other', source: 'other', source_label: 'PsycINFO', searched_on: '2026-08-01'}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    const dated = rows('Databases')
      .filter((item) => within(item).queryByText(/^Last searched/))
      .map((item) => item.getAttribute('data-search-id'));
    expect(dated).toEqual(['newest', 'other']);
  });

  it('keeps what was run, skipped and not returned inside the row details', async () => {
    serve(() => [
      row({
        source: 'pubmed',
        query_text: 'asthma AND hea*',
        reading: '"asthma"[MeSH Terms]',
        skipped: ['hea*'],
        imported: 810,
        not_found_count: 2,
        not_found: ['111', '222'],
      }),
      row({id: 'none', searched_on: '2026-11-01'}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByText('asthma AND hea*')).toBeNull();
    expect(screen.queryByText('111, 222')).toBeNull();

    const [first, second] = rows('Databases');
    await userEvent.click(within(first).getByRole('button', {name: 'Show the query'}));
    expect(within(first).getByText('As run')).toBeInTheDocument();
    expect(within(first).getByText('asthma AND hea*')).toBeInTheDocument();
    expect(within(first).getByText('PubMed read it as')).toBeInTheDocument();
    expect(within(first).getByText('"asthma"[MeSH Terms]')).toBeInTheDocument();
    expect(within(first).getByText('PubMed skipped')).toBeInTheDocument();
    expect(within(first).getByText('hea*')).toBeInTheDocument();
    expect(within(first).getByText('111, 222')).toBeInTheDocument();

    await userEvent.click(within(second).getByRole('button', {name: 'Show the query'}));
    expect(within(second).getByText('The query was not kept')).toBeInTheDocument();
  });

  it.each(['pending', 'running'] as const)('reads again every 3 s while an import is %s, then stops', async (status) => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    let current: 'pending' | 'running' | 'completed' = status;
    const reads = serve(() => [
      row({import_run: {sync_run_id: 'r1', status: current, error_code: null, done: 0, total: 812, can_retry: false}}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(reads.count).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(reads.count).toBe(2);

    current = 'completed';
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(reads.count).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads.count).toBe(3);
  });

  it('a later read that fails keeps the rows and says so, with a retry', async () => {
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    server.use(
      http.get(URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
    );
    await refocus();

    const line = await screen.findByRole('alert');
    expect(line).toHaveTextContent('Could not load the searches');
    expect(rows('Databases')).toHaveLength(1);

    serve(() => [row({}), row({id: 's2'})]);
    await userEvent.click(within(line).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(rows('Databases')).toHaveLength(2);
  });

  it.each([
    [201, true],
    [2, false],
  ])('with %s PMIDs not returned says when only the first are listed', async (count, cut) => {
    const listed = Array.from({length: Math.min(count, 200)}, (_, index) => String(1000 + index));
    serve(() => [row({source: 'pubmed', not_found_count: count, not_found: listed})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await userEvent.click(screen.getByRole('button', {name: 'Show the query'}));
    expect(screen.getByText(listed.join(', '))).toBeInTheDocument();
    expect(screen.queryByText('The first 200 are listed.') !== null).toBe(cut);
  });

  it('counts one record in the singular', async () => {
    serve(() => [row({source: 'pubmed', imported: 810, refused: 1, not_found_count: 1, not_found: ['111']})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.getByText('1 record was refused')).toBeInTheDocument();
    expect(screen.getByText('PubMed did not return 1 record')).toBeInTheDocument();
  });
});

/** Coming back to the window reads the list again. */
async function refocus() {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
}

describe('a row and the files of its search', () => {
  const rowOf = (id: string) => within(document.querySelector<HTMLElement>(`[data-search-id="${id}"]`)!);

  it('offers Add file and Log it again where they apply', async () => {
    serve(() => [
      row({id: 'logged'}),
      row({id: 'here', query_origin: 'run_here'}),
      row({id: 'withdrawn', withdrawn_at: '2026-12-10T12:00:00Z'}),
      row({id: 'left', not_imported_reason: 'no format', imported: 0}),
      row({id: 'none', reported_count: 0, imported: 0}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    const offers = (name: string) =>
      ['logged', 'here', 'withdrawn', 'left', 'none'].filter((id) => rowOf(id).queryByRole('button', {name}) !== null);
    expect(offers('Add file')).toEqual(['logged']);
    // A search with zero results takes no file until its count is corrected.
    expect(offers('Log it again')).toEqual(['logged', 'withdrawn', 'left', 'none']);
  });

  it('a viewer gets neither on any row', async () => {
    serve(() => [row({id: 'logged'}), row({id: 's2', not_imported_reason: 'no format'})], false);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByRole('button', {name: 'Add file'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Log it again'})).toBeNull();
  });

  it('Add file opens the dialog for that search', async () => {
    serve(() => [row({id: 'logged'})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await userEvent.click(screen.getByRole('button', {name: 'Add file'}));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'These records go to your search in Embase of Dec 1, 2026.',
    );
  });
});

describe('SearchSection on a phone', () => {
  const matchMedia = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = (query) => ({...matchMedia(query), matches: query.includes('max-width: 639px')});
  });
  afterEach(() => {
    window.matchMedia = matchMedia;
    focusManager.setFocused(undefined);
  });

  const CARD = ['rounded-lg', 'border', 'p-3'];

  it('shows the skeleton and then the rows as cards, with their writes visible', async () => {
    const reads = serve(() => [
      row({source: 'pubmed', query_text: 'asthma'}),
      row({id: 's2'}),
    ]);
    const open = reads.hold();
    renderSearch();
    const skeleton = screen.getByTestId('search-list-skeleton');
    expect(skeleton.children).toHaveLength(4);
    for (const card of skeleton.children) expect(card).toHaveClass(...CARD);

    open();
    await screen.findByRole('region', {name: 'Databases'});
    for (const card of rows('Databases')) expect(card).toHaveClass(...CARD);
    expect(within(rows('Databases')[0]).getByRole('button', {name: 'Run again'})).toBeInTheDocument();
  });
});

describe('SearchSection skeleton on a wide screen', () => {
  it('is a list of rows, not cards', () => {
    const reads = serve(() => []);
    reads.hold();
    renderSearch();
    for (const item of screen.getByTestId('search-list-skeleton').children) {
      expect(item).not.toHaveClass('rounded-lg');
    }
  });
});

describe('the strategy a search ran', () => {
  it('a run with an earlier strategy says so', async () => {
    serve(() => [
      row({id: 'earlier', strategy: 'earlier'}),
      row({id: 'current', strategy: 'current'}),
      row({id: 'none', strategy: null}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    const marked = rows('Databases')
      .filter((item) => within(item).queryByText('Run with an earlier strategy'))
      .map((item) => item.getAttribute('data-search-id'));
    expect(marked).toEqual(['earlier']);
  });

  /** Keeps the saved text and the runs, and says `strategy` of each as the server does. */
  function serveBoth() {
    const ran: string[] = [];
    const api = serveStrategy(strategyRead());
    serve(() =>
      ran.map((query, index) =>
        row({
          id: `ran-${index}`,
          source: 'pubmed',
          query_origin: 'run_here',
          strategy: query === api.stored?.query_text ? 'current' : 'earlier',
        }),
      ),
    );
    servePubmed();
    server.use(
      http.post(RUN_URL, async ({request}) => {
        ran.push(((await request.json()) as {query_text: string}).query_text);
        const data = {search_id: `ran-${ran.length - 1}`, sync_run_id: null, count: 0, import_status: null};
        return HttpResponse.json({ok: true, data}, {status: 202});
      }),
    );
    renderSearch(STRATEGY_PATH);
    return {api, ran};
  }

  const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', {name}));
  const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
  const EARLIER = 'Run with an earlier strategy';

  it('a run, an edit and a save: Sources says it ran an earlier strategy', async () => {
    const {api} = serveBoth();
    await userEvent.click(await screen.findByRole('button', {name: /^Run and import/}));
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByText(EARLIER)).toBeNull();
    await press('Strategy view');
    await userEvent.type(box(), ' more');
    await press('Sources view');
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(await screen.findByText(EARLIER)).toBeVisible();
  });

  it('after Use the other version with another query, Sources says so too', async () => {
    const {api, ran} = serveBoth();
    await userEvent.click(await screen.findByRole('button', {name: /^Run and import/}));
    await screen.findByRole('region', {name: 'Databases'});
    expect(ran).toEqual(['asthma']);
    await press('Strategy view');
    api.stored = strategyRead(textStrategy('theirs'), 2);
    await userEvent.type(box(), ' mine');
    const dialog = await screen.findByRole('dialog', {}, {timeout: 3000});
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    await press('Sources view');
    expect(await screen.findByText(EARLIER)).toBeVisible();
  });
});
