import {localToday} from '@/lib/search/sources';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {clickTwice, LIST_PATH, renderSearch, searchRow, serveSearches, SEARCHES_URL} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import type {SearchRow} from '@/services/searchService';

const CHECK_URL = `${SEARCHES_URL}/pubmed/check`;
const RUN_URL = `${SEARCHES_URL}/pubmed`;
const RETRY_URL = `${SEARCHES_URL}/:searchId/import`;
const PANEL_PATH = `${LIST_PATH}&searchPanel=paste`;
const OPEN = 'Paste a PubMed query';

beforeEach(() => {
  useLeaveGuardStore.setState({page: null, waiting: null, asker: null});
  usePubmedImportRuns.setState({searchRuns: {}});
});

const ok = (data: unknown, status = 200) => HttpResponse.json({ok: true, data}, {status});
const fail = (code: string, status: number, message = 'x', details?: Record<string, unknown>) =>
  HttpResponse.json({ok: false, error: {code, message, details}}, {status});

const checked = (over: Record<string, unknown> = {}) => ({
  count: 12,
  reading: '"asthma"[MeSH Terms]',
  skipped: [],
  warnings: [],
  limit: 9999,
  ...over,
});
const started = (over: Record<string, unknown> = {}) => ({
  search_id: 'new',
  sync_run_id: 'r1',
  count: 12,
  import_status: 'pending',
  ...over,
});

const failedRow = (over: Partial<SearchRow> = {}) =>
  searchRow({
    id: 'new',
    source: 'pubmed',
    query_text: 'asthma',
    query_origin: 'run_here',
    imported: 0,
    import_run: {sync_run_id: 'r1', status: 'failed', error_code: 'NCBI_UNAVAILABLE', done: 0, total: 12, can_retry: true},
    ...over,
  });

/** Counts the requests to `url`; every one gets `answer()`. */
function post(url: string, answer: () => Response | Promise<Response>) {
  const calls: {count: number; body: unknown} = {count: 0, body: undefined};
  server.use(
    http.post(url, async ({request}) => {
      calls.count += 1;
      calls.body = await request.json().catch(() => undefined);
      return answer();
    }),
  );
  return calls;
}

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const noBox = () => screen.queryByRole('textbox', {name: 'PubMed query'});
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const headerButton = async () => within(screen.getByRole('banner')).findByRole('button', {name: OPEN});
/**
 * The header's button, then the empty state's. The header is filled by an effect, one render
 * after the list: the list on screen does not mean both are there.
 */
async function bothButtons() {
  await screen.findByText('No search yet');
  await headerButton();
  const buttons = screen.getAllByRole('button', {name: OPEN});
  expect(buttons).toHaveLength(2);
  return buttons;
}
const panelParam = () => new URLSearchParams(window.location.search).get('searchPanel');
const back = () => act(async () => window.history.back());

/** Opens the panel from the header and types `text`. */
async function openAndType(text = 'asthma') {
  await userEvent.click(await headerButton());
  await userEvent.type(box(), text);
}
/** Types a query, checks it and waits for the result. */
async function check(text = 'asthma', shown = /records on /) {
  await openAndType(text);
  await userEvent.click(button('Check on PubMed'));
  return screen.findByText(shown);
}

describe('opening the panel', () => {
  it('the empty state and the header offer to paste a query', async () => {
    serveSearches(() => []);
    renderSearch();
    const [, inEmptyState] = await bothButtons();

    await userEvent.click(inEmptyState);
    expect(panelParam()).toBe('paste');
    expect(box()).toHaveFocus();

    await back();
    await waitFor(() => expect(noBox()).toBeNull());
    expect(panelParam()).toBeNull();
  });

  it('a viewer with the panel URL sees the list and the read-only line, no form', async () => {
    serveSearches(() => [searchRow()], false);
    renderSearch(PANEL_PATH);
    expect(await screen.findByText(/Only reviewers and managers/)).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Databases'})).toBeInTheDocument();
    expect(noBox()).toBeNull();
  });

  it('a viewer gets no write button', async () => {
    const row = failedRow({
      import_run: {sync_run_id: 'r1', status: 'failed', error_code: null, done: 0, total: 12, can_retry: false},
    });
    const reads = serveSearches(() => [row], false);
    const open = reads.hold();
    renderSearch();
    const writes = () => [OPEN, 'Try again', 'Run again'].flatMap((name) => screen.queryAllByRole('button', {name}));
    expect(screen.getByTestId('search-list-skeleton')).toBeInTheDocument();
    expect(writes()).toEqual([]);
    open();
    await screen.findByRole('region', {name: 'Databases'});
    expect(writes()).toEqual([]);
  });

  it('the notices are on the panel', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    renderSearch(PANEL_PATH);
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toHaveAttribute(
      'placeholder',
      'Paste the whole query, as you would run it in PubMed',
    );
    expect(screen.getByText(/Checking or running sends this text to PubMed/)).toBeInTheDocument();
    expect(screen.getByText(/Data from PubMed, U\.S\. National Library of Medicine\./)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toHaveAttribute(
      'href',
      'https://www.ncbi.nlm.nih.gov/home/about/policies/',
    );
    await userEvent.type(box(), 'asthma');
    await userEvent.click(button('Check on PubMed'));
    const result = await screen.findByText(/12 records on /);
    expect(result.closest('[role="status"]')).not.toBeNull();
  });
});

describe('checking', () => {
  it('shows the count, the reading and what was skipped, and warns in words', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () =>
      ok(
        checked({
          count: 154074,
          skipped: ['hea*', '"xyz"[tiab]'],
          warnings: [
            {code: 'SHORT_WILDCARD', text: 'hea*'},
            {code: 'UNBALANCED_QUOTES', text: null},
            {code: 'UNBALANCED_BRACKETS', text: null},
            {code: 'OPERATOR_IN_PHRASE', text: 'heart AND lung'},
          ],
        }),
      ),
    );
    renderSearch();
    await check();
    expect(screen.getByText(/^154,074 records on /)).toBeInTheDocument();
    expect(screen.getByText('"asthma"[MeSH Terms]')).toBeInTheDocument();
    expect(screen.getByText(/PubMed skipped 2 parts of the query/)).toBeInTheDocument();
    expect(screen.getByText('"xyz"[tiab]')).toBeInTheDocument();
    expect(screen.getByText('hea* has fewer than 4 letters before the *, so PubMed drops the *.')).toBeInTheDocument();
    expect(screen.getByText('A quotation mark is not closed.')).toBeInTheDocument();
    expect(screen.getByText('A bracket is not closed, or closes nothing.')).toBeInTheDocument();
    expect(screen.getByText('AND, OR or NOT inside quotation marks is read as a word: heart AND lung')).toBeInTheDocument();
    expect(screen.getByText('PubMed found 154,074 records. One search can bring in 9,999.')).toBeInTheDocument();
    expect(screen.getByText(/Split it by publication date/)).toBeInTheDocument();
    expect(button('Run and import 154,074 records')).toBeDisabled();
  });

  it('a query with no record can still be run', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked({count: 0})));
    renderSearch();
    await check();
    expect(button('Log it as zero results')).toBeEnabled();
  });

  it('an edit marks the result as outdated until it is checked again', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    renderSearch();
    await check();
    expect(button('Run and import 12 records')).toBeEnabled();

    await userEvent.type(box(), ' AND child');
    expect(screen.getByText('You changed the query after this check. Check it again.')).toBeInTheDocument();
    expect(screen.getByText(/12 records on /)).toBeInTheDocument();
    expect(button('Run and import 12 records')).toBeDisabled();

    await userEvent.click(button('Check on PubMed'));
    await waitFor(() => expect(button('Run and import 12 records')).toBeEnabled());
    expect(screen.queryByText(/You changed the query/)).toBeNull();
  });

  it('an answer that arrives after an edit is outdated at once', async () => {
    serveSearches(() => []);
    post(CHECK_URL, async () => {
      await delay(150);
      return ok(checked());
    });
    renderSearch();
    await openAndType();
    await userEvent.click(button('Check on PubMed'));
    expect(button('Checking...')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(box(), 'x');
    expect(await screen.findByText(/You changed the query/)).toBeInTheDocument();
    expect(button('Run and import 12 records')).toBeDisabled();
  });
});

describe('running', () => {
  it('sends nothing before a button is pressed, then one request for a double click', async () => {
    let rows: SearchRow[] = [];
    serveSearches(() => rows);
    const checks = post(CHECK_URL, () => ok(checked()));
    const runs = post(RUN_URL, async () => {
      await delay(100);
      rows = [failedRow({import_run: null})];
      return ok(started(), 202);
    });
    renderSearch();
    await openAndType('asthma{Enter}child');
    expect(checks.count + runs.count).toBe(0);
    await userEvent.click(button('Check on PubMed'));
    await screen.findByText(/12 records on /);
    expect(checks.body).toEqual({query_text: 'asthma\nchild'});
    expect(runs.count).toBe(0);

    await userEvent.dblClick(button('Run and import 12 records'));
    await waitFor(() => expect(noBox()).toBeNull());
    expect(runs.count).toBe(1);
    // The person's own day: the server's UTC day can be tomorrow in the evening.
    expect(runs.body).toEqual({query_text: 'asthma\nchild', searched_on: localToday()});
    expect(panelParam()).toBeNull();
    expect(usePubmedImportRuns.getState().searchRuns.p1).toEqual(['r1']);
    const row = screen.getByRole('region', {name: 'Databases'}).querySelector('[data-search-id="new"]');
    await waitFor(() => expect(row).toHaveFocus());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('two clicks in one tick make one search, and a failed run can be pressed again', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    const runs = post(RUN_URL, async () => {
      await delay(20);
      return fail('CONFLICT', 409, 'Busy.');
    });
    renderSearch();
    await check();
    await clickTwice(button('Run and import 12 records'));
    expect(await screen.findByText('Busy.')).toBeInTheDocument();
    expect(runs.count).toBe(1);
    await userEvent.click(button('Run and import 12 records'));
    await waitFor(() => expect(runs.count).toBe(2));
  });

  it('keeps the focus on Run and import while it runs and after it fails, and ignores a second press', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const runs = post(RUN_URL, async () => {
      await gate;
      return fail('CONFLICT', 409, 'Busy.');
    });
    renderSearch();
    await check();
    button('Run and import 12 records').focus();
    await userEvent.keyboard('{Enter}');
    const busy = await screen.findByRole('button', {name: 'Running...'});
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await act(async () => answer());
    await screen.findByText('Busy.');
    expect(runs.count).toBe(1);
    expect(button('Run and import 12 records')).toHaveFocus();
  });

  it('keeps the focus on Check while it checks, and ignores a second press', async () => {
    serveSearches(() => []);
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    const checks = post(CHECK_URL, async () => {
      await gate;
      return ok(checked());
    });
    renderSearch();
    await openAndType();
    button('Check on PubMed').focus();
    await userEvent.keyboard('{Enter}');
    const busy = await screen.findByRole('button', {name: 'Checking...'});
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await act(async () => answer());
    await screen.findByText(/12 records on /);
    expect(checks.count).toBe(1);
    expect(button('Check on PubMed')).toHaveFocus();
    expect(button('Check on PubMed')).toHaveAttribute('aria-disabled', 'false');
  });

  it('tracks nothing when there is nothing to import', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked({count: 0})));
    post(RUN_URL, () => ok(started({sync_run_id: null, count: 0, import_status: null}), 202));
    renderSearch();
    await check();
    await userEvent.click(button('Log it as zero results'));
    await waitFor(() => expect(noBox()).toBeNull());
    expect(usePubmedImportRuns.getState().searchRuns.p1).toBeUndefined();
  });

  it('a search saved without its import closes the panel and says so', async () => {
    let rows: SearchRow[] = [];
    serveSearches(() => rows);
    post(CHECK_URL, () => ok(checked()));
    post(RUN_URL, () => {
      rows = [failedRow()];
      return ok(started({import_status: 'failed'}), 202);
    });
    post(RETRY_URL, () => ok(started({sync_run_id: 'r2', import_status: 'failed'}), 202));
    renderSearch();
    await check();
    await userEvent.click(button(/Run and import/));

    const saved = 'The search is saved, but its import did not start. Press Try again on its row.';
    expect(await screen.findByText(saved)).toHaveAttribute('role', 'status');
    // The router commits the URL in a transition, which may land after the notice.
    await waitFor(() => expect(noBox()).toBeNull());
    expect(screen.getByText('The import stopped at 0 of 12')).toBeInTheDocument();
    expect(usePubmedImportRuns.getState().searchRuns.p1).toBeUndefined();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();

    await userEvent.click(button('Try again'));
    await waitFor(() => expect(button('Try again')).toBeEnabled());
    // Said once, on the row that answered.
    expect(screen.getAllByText(saved)).toHaveLength(1);
    expect(usePubmedImportRuns.getState().searchRuns.p1).toBeUndefined();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
  });

  it.each([
    ['a timeout', () => fail('TIMEOUT', 408)],
    ['a network error', () => HttpResponse.error()],
  ])('after %s reads the list again before another try', async (_name, answer) => {
    const reads = serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    post(RUN_URL, answer);
    renderSearch();
    await check();
    const before = reads.count;
    const open = reads.hold();
    await userEvent.click(button(/Run and import/));
    await waitFor(() => expect(reads.count).toBe(before + 1));
    expect(button('Running...')).toHaveAttribute('aria-disabled', 'true');
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No answer came back. The search may have been saved: look at the list before you try again.',
    );
    expect(box()).toHaveValue('asthma');
    expect(button(/Run and import/)).toBeEnabled();
  });

  it.each([
    ['NCBI_EMAIL_NOT_CONFIGURED', 503, 'Searching is not available now. Nothing was saved.'],
    ['SERVICE_UNAVAILABLE', 503, 'Searching is not available now. Nothing was saved.'],
    ['RATE_LIMIT_EXCEEDED', 429, 'Too many requests. Try again in a minute.'],
    ['EXTERNAL_SERVICE_ERROR', 502, 'PubMed did not answer. Nothing was saved.'],
    ['SEARCH_TOO_LARGE', 422, 'PubMed found 12,000 records. One search can bring in 9,999.'],
  ])('%s is said in words and the text stays', async (code, status, message) => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    post(RUN_URL, () => fail(code, status, 'server', {count: 12000, limit: 9999}));
    renderSearch();
    await check();
    await userEvent.click(button(/Run and import/));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(box()).toHaveValue('asthma');
  });

  it('a check with no answer claims no saved search', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => HttpResponse.error());
    renderSearch();
    await openAndType();
    await userEvent.click(button('Check on PubMed'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    expect(box()).toHaveValue('asthma');
  });
});

describe('a query longer than the server takes', () => {
  const tooLong = 'This query is longer than 50,000 characters, the most one search can take. Shorten it.';

  it('is kept whole, said to be too long, and cannot be checked or run', async () => {
    serveSearches(() => []);
    const checks = post(CHECK_URL, () => ok(checked()));
    renderSearch();
    await check();
    expect(box()).not.toHaveAttribute('maxlength');

    fireEvent.change(box(), {target: {value: 'a'.repeat(50_001)}});
    expect(box()).toHaveValue('a'.repeat(50_001));
    expect(screen.getByRole('alert')).toHaveTextContent(tooLong);
    expect(button('Check on PubMed')).toBeDisabled();
    expect(button('Run and import 12 records')).toBeDisabled();
    expect(checks.count).toBe(1);

    fireEvent.change(box(), {target: {value: 'a'.repeat(50_000)}});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Check on PubMed')).toBeEnabled();
  });

  it('counts characters as the server does, not UTF-16 units', async () => {
    serveSearches(() => []);
    renderSearch(PANEL_PATH);
    fireEvent.change(await screen.findByRole('textbox', {name: 'PubMed query'}), {
      target: {value: '\u{1D6FC}'.repeat(50_000)},
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Check on PubMed')).toBeEnabled();
  });
});

describe('a count of one', () => {
  it('reads as one record and one part', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked({count: 1, skipped: ['hea*']})));
    renderSearch();
    await check('asthma', /^1 record on /);
    expect(
      screen.getByText('PubMed skipped 1 part of the query. It finds nothing until you change it.'),
    ).toBeInTheDocument();
    expect(button('Run and import 1 record')).toBeEnabled();
  });
});

describe('a search whose import did not start', () => {
  const run = (status: 'pending' | 'running' | 'completed' | 'failed', id = 'r2') => ({
    sync_run_id: id,
    status,
    error_code: null,
    done: 0,
    total: 12,
    can_retry: status === 'failed',
  });
  /** Coming back to the window reads the list again. */
  const refocus = () =>
    act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

  it.each(['pending', 'running', 'completed'] as const)(
    'stops saying so once the list shows the import %s, and does not say it again',
    async (status) => {
      let rows: SearchRow[] = [];
      serveSearches(() => rows);
      post(CHECK_URL, () => ok(checked()));
      post(RUN_URL, () => {
        rows = [failedRow()];
        return ok(started({import_status: 'failed'}), 202);
      });
      renderSearch();
      await check();
      await userEvent.click(button(/Run and import/));
      await screen.findByText(/its import did not start/);

      // Someone else pressed Try again.
      rows = [failedRow({import_run: run(status)})];
      await refocus();
      await waitFor(() => expect(screen.queryByText(/its import did not start/)).toBeNull());

      rows = [failedRow({import_run: run('failed')})];
      await refocus();
      await screen.findByText('The import stopped at 0 of 12');
      expect(screen.queryByText(/its import did not start/)).toBeNull();
    },
  );

  it('on a retried row stops saying so too', async () => {
    let rows = [failedRow()];
    serveSearches(() => rows);
    post(RETRY_URL, () => ok(started({sync_run_id: 'r2', import_status: 'failed'}), 202));
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await userEvent.click(button('Try again'));
    await screen.findByText(/its import did not start/);

    rows = [failedRow({import_run: run('running', 'r3')})];
    await refocus();
    await waitFor(() => expect(screen.queryByText(/its import did not start/)).toBeNull());
  });
});

describe('from one panel straight to another', () => {
  const another = () => userEvent.click(button('Go to another panel'));
  const typeInPasteWith: [string, () => Promise<void>, () => Promise<void>][] = [
    [
      'Back',
      async () => {
        await another();
        await userEvent.click(button('Go to the paste panel'));
        await userEvent.type(box(), 'asthma');
      },
      () => back(),
    ],
    [
      'Forward',
      async () => {
        await userEvent.click(await headerButton());
        await another();
        await back();
        await userEvent.type(await screen.findByRole('textbox', {name: 'PubMed query'}), 'asthma');
      },
      () => act(async () => window.history.forward()),
    ],
  ];

  describe.each(typeInPasteWith)('by %s', (_name, arrive, move) => {
    async function ask() {
      serveSearches(() => []);
      renderSearch();
      await screen.findByText('No search yet');
      await arrive();
      await move();
    }

    it('asks first, and keeps the panel and its text', async () => {
      await ask();
      await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(panelParam()).toBe('paste');
      expect(box()).toHaveValue('asthma');
    });

    it('goes to the other panel once the text is given up', async () => {
      await ask();
      await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
      await waitFor(() => expect(noBox()).toBeNull());
      expect(panelParam()).toBe('log');
      await userEvent.click(await headerButton());
      expect(box()).toHaveValue('');
    });
  });
});

describe('rows', () => {
  it('offers to try again only with can_retry, once for a double click', async () => {
    serveSearches(() => [
      failedRow(),
      failedRow({id: 'other', import_run: {sync_run_id: 'r9', status: 'failed', error_code: null, done: 0, total: 1, can_retry: false}}),
    ]);
    const retries = post(RETRY_URL, async () => {
      await delay(100);
      return ok(started({sync_run_id: 'r2'}), 202);
    });
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.getAllByRole('button', {name: 'Try again'})).toHaveLength(1);
    await userEvent.dblClick(button('Try again'));
    await waitFor(() => expect(usePubmedImportRuns.getState().searchRuns.p1).toEqual(['r2']));
    expect(retries.count).toBe(1);
  });

  it('tries again once for two clicks in one tick', async () => {
    serveSearches(() => [failedRow()]);
    const retries = post(RETRY_URL, async () => {
      await delay(20);
      return ok(started({sync_run_id: 'r2'}), 202);
    });
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await clickTwice(button('Try again'));
    await waitFor(() => expect(usePubmedImportRuns.getState().searchRuns.p1).toEqual(['r2']));
    expect(retries.count).toBe(1);
  });

  it('shows the sentence of a 409 and reads the list again', async () => {
    const reads = serveSearches(() => [failedRow()]);
    post(RETRY_URL, () => fail('CONFLICT', 409, 'This search is still importing'));
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    const before = reads.count;
    await userEvent.click(button('Try again'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This search is still importing');
    expect(reads.count).toBe(before + 1);
  });

  it('Run again opens the panel with the text of the row, unchecked', async () => {
    serveSearches(() => [failedRow({query_text: 'asthma AND child'}), searchRow()]);
    const checks = post(CHECK_URL, () => ok(checked()));
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.getAllByRole('button', {name: 'Run again'})).toHaveLength(1);
    await userEvent.click(button('Run again'));
    expect(box()).toHaveValue('asthma AND child');
    expect(panelParam()).toBe('paste');
    expect(screen.queryByText(/records on /)).toBeNull();
    expect(screen.queryByRole('button', {name: /Run and import/})).toBeNull();
    expect(checks.count).toBe(0);
  });

  it('Run again asks before it replaces unsaved text', async () => {
    serveSearches(() => [failedRow({query_text: 'kept query'})]);
    renderSearch();
    await openAndType('mine');
    await userEvent.click(button('Run again'));
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    expect(box()).toHaveValue('mine');
    await userEvent.click(button('Run again'));
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    await waitFor(() => expect(box()).toHaveValue('kept query'));
    expect(panelParam()).toBe('paste');
  });
});

const EXITS: [string, () => Promise<void>][] = [
  ["the browser's Back", () => back()],
  ['Close', () => userEvent.click(button('Close'))],
  ['another section', () => userEvent.click(button('Go to PRISMA'))],
  ['another panel', () => userEvent.click(button('Go to another panel'))],
];

describe.each([
  ['opened from the list', async () => {
    renderSearch();
    await openAndType();
  }],
  ['opened by its URL', async () => {
    renderSearch(PANEL_PATH);
    await userEvent.type(await screen.findByRole('textbox', {name: 'PubMed query'}), 'asthma');
  }],
])('leaving a panel %s', (_name, arrive) => {
  it.each(EXITS)('with unsaved text, %s asks first', async (_exit, leave) => {
    serveSearches(() => []);
    await arrive();

    await leave();
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(box()).toHaveValue('asthma');
    expect(panelParam()).toBe('paste');
    expect(window.location.pathname).toBe('/projects/p1');

    await leave();
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    await waitFor(() => expect(noBox()).toBeNull());
    expect(panelParam()).not.toBe('paste');
    // The text is gone with the panel.
    if (new URLSearchParams(window.location.search).get('tab') === 'search') {
      await userEvent.click(await headerButton());
      expect(box()).toHaveValue('');
    }
  });
});

describe('no question', () => {
  it('with an empty box', async () => {
    serveSearches(() => []);
    renderSearch();
    await userEvent.click(await headerButton());
    await userEvent.click(button('Close'));
    await waitFor(() => expect(noBox()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('with the unedited text of Run again, which closing drops', async () => {
    serveSearches(() => [failedRow()]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await userEvent.click(button('Run again'));
    await back();
    await waitFor(() => expect(noBox()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await userEvent.click(await headerButton());
    expect(box()).toHaveValue('');
  });

  it('after a run', async () => {
    serveSearches(() => []);
    post(CHECK_URL, () => ok(checked()));
    post(RUN_URL, () => ok(started(), 202));
    renderSearch();
    await check();
    await userEvent.click(button(/Run and import/));
    await waitFor(() => expect(noBox()).toBeNull());
    await userEvent.click(button('Go to PRISMA'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.search).toBe('?tab=prisma');
  });
});

describe('focus', () => {
  it.each([
    ['the header button', headerButton],
    ['the empty state button', async () => (await bothButtons())[1]],
  ])('returns to %s on closing', async (_name, find) => {
    serveSearches(() => []);
    renderSearch();
    const opener = await find();
    await userEvent.click(opener);
    expect(box()).toHaveFocus();
    await userEvent.click(button('Close'));
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

it('returns the focus to the header button after unsaved text is left', async () => {
  serveSearches(() => []);
  renderSearch();
  const opener = await headerButton();
  await openAndType();
  await userEvent.click(button('Close'));
  await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
  await waitFor(() => expect(opener).toHaveFocus());
});

it('a later try takes the notice of a search that did not start away', async () => {
  let rows: SearchRow[] = [];
  serveSearches(() => rows);
  post(CHECK_URL, () => ok(checked()));
  post(RUN_URL, () => {
    rows = [failedRow()];
    return ok(started({import_status: 'failed'}), 202);
  });
  post(RETRY_URL, () => ok(started({sync_run_id: 'r2'}), 202));
  renderSearch();
  await check();
  await userEvent.click(button(/Run and import/));
  await screen.findByText(/its import did not start/);
  await userEvent.click(button('Try again'));
  await waitFor(() => expect(screen.queryByText(/its import did not start/)).toBeNull());
});

it('the query never enters the URL or browser storage', async () => {
  const marker = 'zzmarkerzz';
  const seen = () =>
    [
      window.location.pathname,
      window.location.search,
      window.location.hash,
      JSON.stringify(window.history.state),
      JSON.stringify({...window.localStorage}),
      JSON.stringify({...window.sessionStorage}),
    ].join(' ');
  serveSearches(() => [failedRow({query_text: marker})]);
  post(CHECK_URL, () => ok(checked()));
  post(RUN_URL, () => ok(started(), 202));
  renderSearch();

  await check(marker);
  expect(seen()).not.toContain(marker);
  await userEvent.click(button(/Run and import/));
  await waitFor(() => expect(noBox()).toBeNull());
  expect(seen()).not.toContain(marker);
  await userEvent.click(button('Run again'));
  expect(box()).toHaveValue(marker);
  await userEvent.type(box(), 'x');
  await back();
  await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
  expect(seen()).not.toContain(marker);
});
