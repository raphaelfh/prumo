import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {focusManager} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  addButton,
  addSearch,
  renderSearch,
  rowAction,
  rowActions,
  RUN_URL,
  searchRow as row,
  servePubmed,
  serveSearches as serve,
  serveStrategy,
  SEARCHES_URL as URL,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import {runReady} from '@/test/helpers/pubmedRow';
import {server} from '@/test/mocks/server';

/** The runs on screen: the newest of each source, and those of an open fold. */
const rows = (group: string) => [
  ...screen.getByRole('region', {name: group}).querySelectorAll<HTMLElement>('[data-search-id]'),
];
/** Opens every fold on screen. */
async function openFolds() {
  for (const fold of screen.getAllByRole('button', {name: /(other|withdrawn) runs?,/})) await userEvent.click(fold);
}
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
    expect(screen.queryByRole('region', {name: 'Databases'})).toBeNull();
  });

  it('an empty project offers Build a search, and Sources opens on its list', async () => {
    serve(() => []);
    renderSearch();
    await screen.findByText('No search yet');
    expect(screen.getByRole('button', {name: 'Build a search'})).toBeVisible();
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
  });

  it('with a strategy and no search PubMed has a row, not searched, and nothing is called empty', async () => {
    serve(() => []);
    serveStrategy(strategyRead(textStrategy('asthma')));
    renderSearch();
    const databases = within(await screen.findByRole('region', {name: 'Databases'}));
    expect(databases.getAllByRole('listitem')).toHaveLength(1);
    expect(databases.getByText('PubMed')).toBeInTheDocument();
    expect(databases.getByText('Not searched')).toBeInTheDocument();
    expect(screen.queryByText('No search yet')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Build a search'})).toBeNull();
    await addSearch('Paste a PubMed query');
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toBeInTheDocument();
  });

  it('a failed read offers to try again', async () => {
    server.use(
      http.get(URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
    );
    renderSearch();
    expect(await screen.findByText('Could not read the searches. Nothing runs until they are read.')).toBeInTheDocument();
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
    await screen.findByRole('region', {name: 'Databases'});
    await openFolds();
    expect(screen.getByText('Withdrawn by Bia on Dec 10, 2026')).toBeInTheDocument();
    expect(within(rows('Databases')[0]).getByText('Embase').closest('s')).not.toBeNull();
  });

  it('dates the last search of a source on its newest live row only', async () => {
    serve(() => [
      row({id: 'withdrawn', searched_on: '2026-12-20', withdrawn_at: '2026-12-21T12:00:00Z'}),
      row({id: 'newest', searched_on: '2026-10-01'}),
      row({id: 'older', searched_on: '2026-09-01'}),
      row({id: 'other', source: 'other', source_label: 'PsycINFO', searched_on: '2026-08-01'}),
    ]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await openFolds();
    expect(rows('Databases')).toHaveLength(4);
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
    expect(line).toHaveTextContent('Could not read the searches. Nothing runs until they are read.');
    expect(rows('Databases')).toHaveLength(1);

    serve(() => [row({}), row({id: 's2', source: 'scopus'})]);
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

  it.each([
    ['clinicaltrials', 'register', 201, true, '201 records came back from ClinicalTrials.gov but could not be read'],
    ['pubmed', 'database', 1, false, '1 record came back from PubMed but could not be read'],
  ] as const)('lists the records of %s that could not be read', async (source, kind, count, cut, line) => {
    const listed = Array.from({length: Math.min(count, 200)}, (_, index) => String(1000 + index));
    serve(() => [row({source, kind, unreadable_count: count, unreadable: listed})]);
    renderSearch();
    await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
    expect(screen.getAllByText(line)).toHaveLength(2);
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

describe('the imports that no search stands for', () => {
  const unnamed = {
    unnamed_files: [{file_name: 'export.ris', imported: 3, refused: 0, complete: true, last_import: '2026-12-30T12:00:00Z'}],
    unnamed_records: 1,
  };

  it('names each file with its count, says how to name its source, and opens the import', async () => {
    serve(() => [row()], true, unnamed);
    renderSearch();
    const section = within(await screen.findByRole('region', {name: 'No search recorded'}));
    expect(section.getByText('export.ris')).toBeInTheDocument();
    expect(section.getByText('3 imported, last on Dec 30, 2026')).toBeInTheDocument();
    expect(section.getByText(/^1 record came without a file/)).toBeInTheDocument();
    expect(section.getByText(/import them again in the same way and choose the source/)).toBeInTheDocument();
    await userEvent.click(section.getByRole('button', {name: 'Import files'}));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('a viewer sees the files and is asked to do nothing', async () => {
    serve(() => [row()], false, unnamed);
    renderSearch();
    const section = within(await screen.findByRole('region', {name: 'No search recorded'}));
    expect(section.getByText('export.ris')).toBeInTheDocument();
    expect(section.queryByRole('button')).toBeNull();
    expect(section.queryByText(/choose the source/)).toBeNull();
  });

  it('is not there once every import has its search', async () => {
    serve(() => [row()], true, {unnamed_files: [], unnamed_records: 0});
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByRole('region', {name: 'No search recorded'})).toBeNull();
  });
});

describe('a row and the files of its search', () => {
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
    await openFolds();
    expect(await rowActions('logged')).toEqual(['Add file', 'Log it again']);
    expect(await rowActions('here')).toEqual([]);
    // A search with zero results takes no file until its count is corrected.
    for (const id of ['withdrawn', 'left', 'none']) expect(await rowActions(id), id).toEqual(['Log it again']);
  });

  it('a viewer gets neither on any row', async () => {
    serve(() => [row({id: 'logged'}), row({id: 's2', not_imported_reason: 'no format'})], false);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await openFolds();
    expect(screen.queryByRole('button', {name: 'More actions'})).toBeNull();
  });

  it('Add file opens the dialog for that search', async () => {
    serve(() => [row({id: 'logged'})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await rowAction('Add file');
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'These references go to your search in Embase of Dec 1, 2026.',
    );
  });
});

/** The rows of the skeleton, under the heading of each of its two groups. */
const placeholders = (skeleton: HTMLElement) =>
  [...skeleton.children].flatMap((group) => [...group.lastElementChild!.children]);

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
    expect(placeholders(skeleton)).toHaveLength(5);
    for (const card of placeholders(skeleton)) expect(card).toHaveClass(...CARD);

    open();
    await screen.findByRole('region', {name: 'Databases'});
    const cards = within(screen.getByRole('region', {name: 'Databases'})).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card).toHaveClass(...CARD);
    expect(within(rows('Databases')[0]).getByRole('button', {name: 'More actions'})).toBeVisible();
  });
});

describe('SearchSection skeleton on a wide screen', () => {
  it('is a list of rows, not cards', () => {
    const reads = serve(() => []);
    reads.hold();
    renderSearch();
    for (const item of placeholders(screen.getByTestId('search-list-skeleton'))) {
      expect(item).not.toHaveClass('rounded-lg');
    }
  });
});

describe('the strategy a search ran', () => {
  const FROM_PROTOCOL = "Query differs from the protocol's";
  const FROM_WORKING = 'Query differs from the strategy in Search';

  it.each([
    ['protocol', FROM_PROTOCOL, FROM_WORKING],
    ['working', FROM_WORKING, FROM_PROTOCOL],
    [undefined, FROM_WORKING, FROM_PROTOCOL],
  ] as const)('a run whose query differs says from what: %s', async (comparedWith, said, unsaid) => {
    const searches = [
      row({id: 'earlier', strategy: 'earlier'}),
      row({id: 'current', strategy: 'current'}),
      row({id: 'none', strategy: null}),
    ];
    server.use(
      http.get(URL, () =>
        HttpResponse.json({ok: true, data: {searches, can_review: true, compared_with: comparedWith}}),
      ),
    );
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await openFolds();
    expect(rows('Databases')).toHaveLength(3);
    const marked = rows('Databases')
      .filter((item) => within(item).queryByText(said))
      .map((item) => item.getAttribute('data-search-id'));
    expect(marked).toEqual(['earlier']);
    expect(screen.queryByText(unsaid)).toBeNull();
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
    renderSearch();
    return {api, ran};
  }

  const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', {name}));
  const box = () => screen.findByRole('textbox', {name: 'PubMed query'});
  const EARLIER = 'Query differs from the strategy in Search';

  it('a run, an edit and a save: Sources says its query differs', async () => {
    const {api, ran} = serveBoth();
    await userEvent.click(await runReady());
    await waitFor(() => expect(rows('Databases')).toHaveLength(1));
    expect(ran).toEqual(['asthma']);
    expect(screen.queryByText(EARLIER)).toBeNull();
    await press('Strategy view');
    await userEvent.type(await box(), ' more');
    await press('Sources view');
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(await screen.findByText(EARLIER)).toBeVisible();
  });

  it('after Use the other version with another query, Sources says so too', async () => {
    const {api, ran} = serveBoth();
    await userEvent.click(await runReady());
    await waitFor(() => expect(rows('Databases')).toHaveLength(1));
    expect(ran).toEqual(['asthma']);
    await press('Strategy view');
    await userEvent.type(await box(), ' mine');
    // Changed elsewhere before the delayed save goes out.
    api.stored = strategyRead(textStrategy('theirs'), 2);
    const dialog = await screen.findByRole('dialog', {}, {timeout: 3000});
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    await press('Sources view');
    expect(await screen.findByText(EARLIER)).toBeVisible();
  });
});

const registers = () => within(screen.getByRole('region', {name: 'Registers'}));
const OFFER = 'Search ClinicalTrials.gov';
const LOG_OFFER = 'Log a search';

describe('the registers offered in Sources', () => {
  it('ClinicalTrials.gov and WHO ICTRP have a row under Registers', async () => {
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    const inside = registers();
    expect(inside.getByText('ClinicalTrials.gov')).toBeInTheDocument();
    expect(inside.getByText('Search it here, with whole words only.')).toBeInTheDocument();
    expect(inside.getByRole('button', {name: OFFER})).toBeInTheDocument();
    expect(inside.getByText('WHO ICTRP')).toBeInTheDocument();
    expect(inside.getByText('Search on their site, then log it here.')).toBeInTheDocument();
    expect(inside.getByRole('button', {name: LOG_OFFER})).toBeInTheDocument();
  });

  it('they have it with no search too, under the empty state', async () => {
    serve(() => []);
    renderSearch();
    const empty = await screen.findByText('No search yet');
    const region = screen.getByRole('region', {name: 'Registers'});
    expect(empty.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(region).getByRole('button', {name: OFFER})).toBeInTheDocument();
    expect(within(region).getByRole('button', {name: LOG_OFFER})).toBeInTheDocument();
  });

  it('the ICTRP row stays after a search, with its run, and waits again when that is withdrawn', async () => {
    const ictrp = row({id: 'ictrp', source: 'ictrp', kind: 'register'});
    let rows = [row({})];
    serve(() => rows);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    expect(registers().getByRole('button', {name: LOG_OFFER})).toBeInTheDocument();

    rows = [row({}), ictrp];
    await refocus();
    await waitFor(() => expect(ids('Registers')).toEqual(['ictrp']));
    expect(registers().getByRole('button', {name: LOG_OFFER})).toBeInTheDocument();
    expect(registers().getByText('WHO ICTRP')).toBeInTheDocument();
    expect(registers().getAllByRole('listitem')).toHaveLength(2);
    expect(registers().getByRole('button', {name: OFFER})).toBeInTheDocument();

    rows = [row({}), {...ictrp, withdrawn_at: '2026-12-10T12:00:00Z'}];
    await refocus();
    expect(await screen.findByRole('button', {name: '1 withdrawn run, no longer reported as a source'})).toBeInTheDocument();
    expect(registers().getByRole('button', {name: LOG_OFFER})).toBeInTheDocument();
  });

  it('a viewer reads both rows and gets no button to search or log', async () => {
    serve(() => [row({id: 'reg', source: 'clinicaltrials', kind: 'register'})], false);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    expect(screen.queryByRole('button', {name: OFFER})).toBeNull();
    expect(screen.queryByRole('button', {name: LOG_OFFER})).toBeNull();
    expect(ids('Registers')).toEqual(['reg']);
    expect(registers().getByText('WHO ICTRP')).toBeInTheDocument();
    expect(registers().getByText('Not searched')).toBeInTheDocument();
  });

  it('the button of the ICTRP row opens the log panel for ICTRP', async () => {
    serve(() => []);
    renderSearch();
    await userEvent.click(await screen.findByRole('button', {name: LOG_OFFER}));
    const panel = await screen.findByRole('region', {name: 'Log a search I already ran'});
    expect(within(panel).getByRole('combobox', {name: 'Where the references came from'})).toHaveTextContent('ICTRP');
  });
});

const registerRow = (over: Partial<Parameters<typeof row>[0]> = {}) =>
  row({
    id: 'reg',
    source: 'clinicaltrials',
    kind: 'register',
    query_origin: 'run_here',
    query_text: '"heart failure"',
    register_run: {
      concepts: ['Heart failure', 'Readmission'],
      left_out: ['readmi*', 'rehosp*'],
      api_version: '2.0.5',
      data_timestamp: '2026-12-22T10:00:05',
    },
    ...over,
  });

const theRow = () => within(document.querySelector<HTMLElement>('[data-search-id="reg"]')!);
const details = () => userEvent.click(theRow().getByRole('button', {name: 'Show the query'}));

describe('a row of a ClinicalTrials.gov run', () => {
  it('a register row tells its concepts, what was not sent and the date of the data', async () => {
    serve(() => [registerRow()]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    await details();
    expect(theRow().getByText('Concepts: Heart failure, Readmission')).toBeInTheDocument();
    expect(theRow().getByText('Not sent: readmi*, rehosp*')).toBeInTheDocument();
    expect(theRow().getByText('Data of Dec 22, 2026, API 2.0.5. The register added synonyms.')).toBeInTheDocument();
  });

  it.each([
    [2, 'ClinicalTrials.gov did not return 2 records'],
    [1, 'ClinicalTrials.gov did not return 1 record'],
  ])('a register row says that ClinicalTrials.gov, not PubMed, did not return records (%s)', async (count, line) => {
    serve(() => [registerRow({not_found_count: count, not_found: ['NCT001', 'NCT002'].slice(0, count)})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    expect(theRow().getAllByText(line)).toHaveLength(1);
    await details();
    expect(theRow().getAllByText(line)).toHaveLength(2);
    expect(screen.queryByText(/PubMed did not return/)).toBeNull();
  });

  it('Try again on a register row sends one request', async () => {
    let calls = 0;
    let answer = () => {};
    // Held: an answer between the two presses would make the second one a new, rightful request.
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serve(() => [
      registerRow({
        import_run: {sync_run_id: 'r1', status: 'failed', error_code: 'REGISTER_UNAVAILABLE', done: 0, total: 5, can_retry: true},
      }),
    ]);
    server.use(
      http.post(`${URL}/reg/import`, async () => {
        calls += 1;
        await held;
        const data = {search_id: 'reg', sync_run_id: 'r2', count: 5, import_status: 'pending'};
        return HttpResponse.json({ok: true, data}, {status: 202});
      }),
    );
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    const again = theRow().getByRole('button', {name: 'Try again'});
    await userEvent.dblClick(again);
    await waitFor(() => expect(calls).toBe(1));
    expect(again).toBeDisabled();
    answer();
    // Closed until the list is read again: a second request would have been sent by then.
    await waitFor(() => expect(again).toBeEnabled());
    expect(calls).toBe(1);
  });

  it('a register row cannot repeat its query on PubMed', async () => {
    serve(() => [registerRow()]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    expect(await rowActions('reg')).toEqual(['Update search']);
  });
});

describe('the focus after a panel of a register', () => {
  const close = () => userEvent.click(screen.getByRole('button', {name: 'Close'}));
  const offer = () => registers().getByRole('button', {name: OFFER});

  it.each([OFFER, LOG_OFFER])('Close gives the focus back to the button that opened the panel: %s', async (name) => {
    serveStrategy(strategyRead());
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    const opener = registers().getByRole('button', {name});
    await userEvent.click(opener);
    await screen.findByRole('button', {name: 'Close'});
    await close();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('Close after one panel opened another gives the focus to Add: guide to register panel', async () => {
    serveStrategy(strategyRead());
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    await addSearch('Log a search I already ran');
    const log = await screen.findByRole('region', {name: 'Log a search I already ran'});
    await userEvent.click(within(log).getByRole('combobox', {name: 'Where the references came from'}));
    await userEvent.click(await screen.findByRole('option', {name: 'ClinicalTrials.gov'}));
    await userEvent.click(within(log).getByRole('button', {name: OFFER}));
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    await screen.findByRole('heading', {name: OFFER});
    await close();
    await waitFor(async () => expect(await addButton()).toHaveFocus());
  });

  it('Close after one panel opened another gives the focus to Add: register panel to log panel', async () => {
    serveStrategy(strategyRead());
    serve(() => [row({})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Registers'});
    await userEvent.click(offer());
    await userEvent.click(await screen.findByRole('button', {name: 'Log a WHO ICTRP search'}));
    await screen.findByRole('region', {name: 'Log a search I already ran'});
    await close();
    await waitFor(async () => expect(await addButton()).toHaveFocus());
  });
});
