import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {localToday} from '@/lib/search/sources';
import {
  addButton,
  addSearch,
  clickTwice,
  LIST_PATH,
  renderSearch,
  rowAction,
  rowActions,
  searchRow,
  serveSearches,
  SEARCHES_URL,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import type {SearchRow} from '@/services/searchService';

const RIS_URL = '*/api/v1/projects/:projectId/articles/import/ris';
const LOG_PATH = `${LIST_PATH}&searchPanel=log`;
const OPEN = 'Log a search I already ran';
const MARKER = 'zzmarkerquery';
const TODAY = localToday();

beforeEach(() => {
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  server.use(
    http.get(`${RIS_URL}/seen`, () =>
      HttpResponse.json({ok: true, data: {imported_at: null, file_name: null, search: null}}),
    ),
  );
});

const ok = (data: unknown, status = 200) => HttpResponse.json({ok: true, data}, {status});

function postLog(answer: () => Response | Promise<Response> = () => ok({id: 'new'}, 201)) {
  const calls: {count: number; body: Record<string, unknown>} = {count: 0, body: {}};
  server.use(
    http.post(SEARCHES_URL, async ({request}) => {
      calls.count += 1;
      calls.body = (await request.json()) as Record<string, unknown>;
      return answer();
    }),
  );
  return calls;
}

const panel = () => screen.getByRole('region', {name: OPEN});
const noPanel = () => screen.queryByRole('region', {name: OPEN});
const inPanel = () => within(panel());
const source = () => inPanel().getByRole('combobox', {name: 'Where the references came from'});
const date = () => inPanel().getByLabelText('Date of the search');
const query = () => inPanel().getByRole('textbox', {name: 'The query, as you ran it'});
const radio = (name: string) => inPanel().getByRole('radio', {name});
const button = (name: string) => inPanel().getByRole('button', {name});
const save = () => button('Log the search');
const panelParam = () => new URLSearchParams(window.location.search).get('searchPanel');
const back = () => act(async () => window.history.back());

async function chooseSource(name: string) {
  await userEvent.click(source());
  await userEvent.click(await screen.findByRole('option', {name}));
}

async function open(rows: SearchRow[] = []) {
  const reads = serveSearches(() => rows);
  renderSearch(LOG_PATH);
  await screen.findByRole('region', {name: OPEN});
  return reads;
}

/** Fills source, query and outcome. */
async function fill(name: string, outcome: string) {
  await chooseSource(name);
  await userEvent.type(query(), MARKER);
  await userEvent.click(radio(outcome));
}

const nothingFound = () => fill('Embase', 'It found nothing');

describe('opening the panel', () => {
  it('Add offers to log a search and to paste a query, also with no search', async () => {
    serveSearches(() => []);
    renderSearch();
    await screen.findByText('No search yet');
    await addSearch(OPEN);
    expect(panelParam()).toBe('log');
    expect(panel()).toBeInTheDocument();
    await userEvent.click(button('Close'));
    await addSearch('Paste a PubMed query');
    expect(panelParam()).toBe('paste');
    expect(noPanel()).toBeNull();
  });

  it('a viewer gets no button and no form, the URL included', async () => {
    serveSearches(() => [], false);
    renderSearch(LOG_PATH);
    await screen.findByText('No search yet');
    expect(screen.queryByRole('button', {name: 'Add files or log a search'})).toBeNull();
    expect(noPanel()).toBeNull();
  });

  it('focuses the first field and gives the focus back to the opener', async () => {
    serveSearches(() => [searchRow()]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await addSearch(OPEN);
    await waitFor(() => expect(source()).toHaveFocus());
    await userEvent.click(button('Close'));
    await waitFor(async () => expect(await addButton()).toHaveFocus());
  });
});

describe('the guide', () => {
  it('shows the steps, the limit and the page of a source', async () => {
    await open();
    await chooseSource('Embase');
    expect(inPanel().getByRole('heading', {name: 'How to export from Embase'})).toBeInTheDocument();
    expect(inPanel().getByText('Tick the results and choose Export.')).toBeInTheDocument();
    expect(inPanel().getByText('10,000 records per export for registered users')).toBeInTheDocument();
    expect(inPanel().getByRole('link', {name: /^From: /})).toHaveAttribute(
      'href',
      'https://www.elsevier.support/embase/answer/how-do-i-export-my-search-results',
    );
  });

  it.each(['LILACS', 'ICTRP', 'ClinicalTrials.gov', 'Other'])('says %s has no confirmed limit', async (name) => {
    await open();
    await chooseSource(name);
    expect(inPanel().getByText('Export limit not confirmed')).toBeInTheDocument();
  });

  it('links every page a source cites', async () => {
    await open();
    await chooseSource('Web of Science');
    expect(inPanel().getAllByRole('link', {name: /^From: /}).map((link) => link.getAttribute('href'))).toEqual([
      'https://library.bath.ac.uk/web-of-science-all-databases/saving',
      'https://library-guides.ucl.ac.uk/web-of-science/exporting',
    ]);
  });

  it('offers the paste panel for PubMed', async () => {
    await open();
    await chooseSource('PubMed');
    expect(inPanel().getByText('prumo can run PubMed for you. Paste the query instead.')).toBeInTheDocument();
    await userEvent.click(button('Paste a PubMed query'));
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    expect(panelParam()).toBe('paste');
  });

  it('the guide of ClinicalTrials.gov offers to search it here', async () => {
    await open();
    await chooseSource('ClinicalTrials.gov');
    expect(inPanel().getByText('Search it here, with whole words only.')).toBeInTheDocument();
    await userEvent.click(button('Search ClinicalTrials.gov'));
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    expect(panelParam()).toBe('register');
  });
});

describe('the form', () => {
  it('starts at today, with no outcome, and refuses a later date', async () => {
    const calls = postLog();
    await open();
    expect(date()).toHaveValue(TODAY);
    for (const item of inPanel().getAllByRole('radio')) expect(item).not.toBeChecked();
    await nothingFound();
    fireEvent.change(date(), {target: {value: '2999-01-01'}});
    await userEvent.click(save());
    expect(await inPanel().findByText('The date of the search cannot be in the future.')).toBeInTheDocument();
    expect(calls.count).toBe(0);
  });

  it('needs the query or the tick, and an outcome', async () => {
    const calls = postLog();
    await open();
    await chooseSource('Embase');
    await userEvent.click(save());
    expect(await inPanel().findByText('Paste the query, or say that you did not keep it.')).toBeInTheDocument();
    expect(inPanel().getByText('Choose what came of the search.')).toBeInTheDocument();
    await userEvent.click(inPanel().getByRole('checkbox', {name: 'I did not keep it'}));
    await userEvent.click(radio('It found nothing'));
    await userEvent.click(save());
    await waitFor(() => expect(calls.count).toBe(1));
    expect(calls.body).toEqual({source: 'embase', searched_on: TODAY, reported_count: 0, request_id: expect.any(String)});
  });

  it('records left out need a reason and send the count when given', async () => {
    const calls = postLog();
    await open();
    await fill('Scopus', 'The records are not imported');
    await userEvent.click(save());
    expect(await inPanel().findByText('Write why the records are not imported.')).toBeInTheDocument();
    await userEvent.type(inPanel().getByRole('textbox', {name: 'Why not'}), 'No format');
    await userEvent.type(inPanel().getByRole('spinbutton', {name: 'Records the site showed (optional)'}), '37');
    await userEvent.click(save());
    await waitFor(() => expect(calls.count).toBe(1));
    expect(calls.body).toEqual({
      source: 'scopus',
      searched_on: TODAY,
      query_text: MARKER,
      reported_count: 37,
      not_imported_reason: 'No format',
      request_id: expect.any(String),
    });
    expect(calls.body).not.toHaveProperty('query_origin');
  });

  it('ICTRP starts at not imported', async () => {
    await open();
    await chooseSource('ICTRP');
    expect(radio('The records are not imported')).toBeChecked();
    await chooseSource('Embase');
    expect(radio('The records are not imported')).not.toBeChecked();
  });

  it('a failed save keeps the form', async () => {
    postLog(() => HttpResponse.json({ok: false, error: {code: 'CONFLICT', message: 'Busy.'}}, {status: 409}));
    await open();
    await nothingFound();
    await userEvent.click(save());
    expect(await inPanel().findByText('Busy.')).toBeInTheDocument();
    expect(query()).toHaveValue(MARKER);
  });

  it("says to wait when the route's own limit answers", async () => {
    // slowapi's body: no envelope, `error` a string.
    postLog(() => HttpResponse.json({error: 'Rate limit exceeded: 60 per 1 minute'}, {status: 429}));
    await open();
    await nothingFound();
    await userEvent.click(save());
    expect(await inPanel().findByText('Too many requests. Try again in a minute.')).toBeInTheDocument();
  });

  it('a double click logs one search', async () => {
    const calls = postLog(async () => {
      await delay(50);
      return ok({id: 'new'}, 201);
    });
    await open();
    await nothingFound();
    await userEvent.dblClick(save());
    await waitFor(() => expect(noPanel()).toBeNull());
    expect(calls.count).toBe(1);
  });

  it('two clicks in one tick log one search', async () => {
    const calls = postLog(async () => {
      await delay(20);
      return ok({id: 'new'}, 201);
    });
    await open();
    await nothingFound();
    await clickTwice(save());
    await waitFor(() => expect(noPanel()).toBeNull());
    expect(calls.count).toBe(1);
  });

  it('an empty form sends the focus to the source', async () => {
    await open();
    await userEvent.click(save());
    expect(await inPanel().findByText('Choose what came of the search.')).toBeInTheDocument();
    await waitFor(() => expect(source()).toHaveFocus());
  });

  it('a missing outcome sends the focus to the first choice', async () => {
    await open();
    await chooseSource('Embase');
    await userEvent.type(query(), MARKER);
    await userEvent.click(save());
    expect(await inPanel().findByText('Choose what came of the search.')).toBeInTheDocument();
    await waitFor(() => expect(inPanel().getAllByRole('radio')[0]).toHaveFocus());
  });

  it('the focus follows the screen: an empty name of Other comes before the outcome', async () => {
    await open();
    await chooseSource('Other');
    await userEvent.type(query(), MARKER);
    await userEvent.click(save());
    expect(await inPanel().findByText('Write the name of the source.')).toBeInTheDocument();
    await waitFor(() => expect(inPanel().getByRole('textbox', {name: 'Name of the source'})).toHaveFocus());
  });

  it('the form takes nothing more while the request runs: its panel closes with the answer', async () => {
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    postLog(async () => {
      await gate;
      return ok({id: 'new'}, 201);
    });
    await open();
    await nothingFound();
    await userEvent.click(save());
    await waitFor(() => expect(save()).toBeDisabled());
    expect(query()).toBeDisabled();
    expect(source()).toBeDisabled();
    await act(async () => answer());
    await waitFor(() => expect(noPanel()).toBeNull());
  });

  it('the field that had the focus has it again after a refused save', async () => {
    await open();
    await nothingFound();
    let refuse = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    postLog(async () => {
      await held;
      return HttpResponse.json({ok: false, error: {code: 'FAILED', message: 'x'}}, {status: 500});
    });
    date().focus();
    fireEvent.submit(date().closest('form')!);
    await waitFor(() => expect(date()).toBeDisabled());
    // A browser takes the focus from a field that is off. jsdom does not: it goes with an element that is removed.
    const taker = document.body.appendChild(document.createElement('input'));
    act(() => taker.focus());
    taker.remove();
    expect(document.body).toHaveFocus();
    refuse();
    expect(await inPanel().findByRole('alert')).toBeInTheDocument();
    expect(date()).toHaveFocus();
  });

  it('after a save goes to the new row', async () => {
    let rows: SearchRow[] = [];
    postLog(() => {
      rows = [searchRow({id: 'new', reported_count: 0, imported: 0})];
      return ok({id: 'new'}, 201);
    });
    serveSearches(() => rows);
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await nothingFound();
    await userEvent.click(save());
    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).toHaveFocus());
    await waitFor(() => expect(noPanel()).toBeNull());
    expect(panelParam()).toBeNull();
  });

  it('a lost answer reads the list again before a new try', async () => {
    postLog(() => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 504}));
    const reads = await open();
    await nothingFound();
    const release = reads.hold();
    const before = reads.count;
    await userEvent.click(save());
    await waitFor(() => expect(reads.count).toBeGreaterThan(before));
    expect(save()).toBeDisabled();
    await act(async () => release());
    expect(await inPanel().findByText(/^No answer came back/)).toBeInTheDocument();
    expect(query()).toHaveValue(MARKER);
    expect(save()).toBeEnabled();
  });

  it('a press after a lost answer asks for the same search again, and a changed one is another', async () => {
    const ids: unknown[] = [];
    let answers = false;
    const calls = postLog(() => {
      ids.push(calls.body.request_id);
      return answers ? ok({id: 'new'}, 201) : HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 504});
    });
    await open();
    await nothingFound();
    await userEvent.click(save());
    expect(
      await inPanel().findByText('No answer came back. Press “Log the search” again without a change: it is saved only once.'),
    ).toBeInTheDocument();
    await userEvent.type(query(), '2');
    await userEvent.click(save());
    await waitFor(() => expect(ids).toHaveLength(2));
    await waitFor(() => expect(save()).toBeEnabled());
    answers = true;
    await userEvent.click(save());
    await waitFor(() => expect(noPanel()).toBeNull());
    expect(ids[0]).toEqual(expect.any(String));
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[1]);
  });
});

describe('leaving', () => {
  it.each([
    ['Back', () => back()],
    ['Close', () => userEvent.click(button('Close'))],
  ])('%s asks first with an unsaved form', async (_name, leave) => {
    await open();
    await userEvent.type(query(), MARKER);
    await leave();
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    expect(query()).toHaveValue(MARKER);
    await leave();
    await userEvent.click(await screen.findByRole('button', {name: 'Leave without saving'}));
    await waitFor(() => expect(noPanel()).toBeNull());
  });

  it('keeps the query out of the URL and the browser storage, Log it again included', async () => {
    const clean = () => {
      expect(window.location.href).not.toContain(MARKER);
      expect(JSON.stringify([window.history.state, {...localStorage}, {...sessionStorage}])).not.toContain(MARKER);
    };
    serveSearches(() => [searchRow({query_text: MARKER})]);
    renderSearch();
    await screen.findByRole('region', {name: 'Databases'});
    await rowAction('Log it again');
    expect(query()).toHaveValue(MARKER);
    expect(date()).toHaveValue(TODAY);
    expect(source()).toHaveTextContent('Embase');
    clean();
    await userEvent.type(query(), ' more');
    clean();
    await back();
    await screen.findByRole('button', {name: 'Keep editing'});
    clean();
  });
});

const FILE = 'TY  - JOUR\nTI  - Study 1\nER  - \n';
const ref = {id: 'new', source: 'embase', source_label: null, searched_on: TODAY};

interface Batch {
  search?: Record<string, unknown>;
  sync_run_id?: string;
}

/** Answers each batch; `failures` by call number. The import makes search `new`, or joins `joins`. */
function serveImport({failures = {} as Record<number, number>, joins = null as null | typeof ref} = {}) {
  const bodies: Batch[] = [];
  server.use(
    http.post(RIS_URL, async ({request}) => {
      bodies.push((await request.json()) as Batch);
      const status = failures[bodies.length];
      if (status) return HttpResponse.json({ok: false, error: {code: 'X', message: 'Broke.'}}, {status});
      return ok({
        sync_run_id: 'r1',
        created: 1,
        skipped: 0,
        failed: [],
        search: joins ?? ref,
        search_existed: joins !== null || bodies.at(-1)?.search?.id !== undefined,
      });
    }),
  );
  return bodies;
}

/** Picks a file in the dialog and imports it. */
async function importFile(name = 'a.ris', text = FILE) {
  await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, new File([text], name));
  await userEvent.click(await screen.findByRole('button', {name: /^Import \d/}));
}
const closeDialog = () => userEvent.keyboard('{Escape}');
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull();

async function toFiles(count = '') {
  await fill('Embase', 'I have files');
  if (count) await userEvent.type(inPanel().getByRole('spinbutton'), count);
  await userEvent.click(button('Add file'));
  await screen.findByRole('dialog');
}

describe('the files of a logged search', () => {
  it('two clicks in one tick on Import send one file once, and the panel says the search is saved', async () => {
    const bodies = serveImport();
    serveSearches(() => (bodies.length ? [searchRow({id: 'new', imported: 1, reported_count: 812})] : []));
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles('812');
    await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, new File([FILE], 'a.ris'));
    await clickTwice(await screen.findByRole('button', {name: /^Import \d/}));
    await screen.findByText('1 imported');
    expect(bodies).toHaveLength(1);
    await closeDialog();
    expect(await inPanel().findByRole('button', {name: 'Add another file'})).toBeInTheDocument();
  });

  it('a PubMed file goes the PubMed way, into the same search, and the panel is done', async () => {
    const started: unknown[] = [];
    server.use(
      http.post('*/api/v1/projects/:projectId/imports/pubmed', async ({request}) => {
        const body = (await request.json()) as {dry_run: boolean};
        if (body.dry_run) {
          return ok({kind: 'dry_run', received: 2, distinct: 2, already_in_project: 0, new: 2, duplicate_in_request: 0});
        }
        started.push(body);
        return ok({kind: 'started', status: 'pending', sync_run_id: 's1'}, 202);
      }),
      http.get('*/api/v1/projects/:projectId/imports/:syncRunId', () => delay('infinite')),
    );
    await open();
    await toFiles();
    await userEvent.upload(
      document.getElementById('ris-file-input') as HTMLInputElement,
      new File(['PMID- 11\nTI  - A\n\nPMID- 22\nTI  - B\n'], 'set.nbib'),
    );
    await screen.findByRole('dialog', {name: 'Import from PubMed'});
    expect(screen.getByText(/These references go to your search in Embase of/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Check'})).toBeEnabled());
    await userEvent.click(screen.getByRole('button', {name: 'Check'}));
    await userEvent.click(await screen.findByRole('button', {name: /^Import/}));
    await waitFor(() =>
      expect(started).toEqual([
        {pmids: ['11', '22'], dry_run: false, search: {source: 'embase', searched_on: TODAY, query_text: MARKER}},
      ]),
    );
    await waitFor(() => expect(noPanel()).toBeNull());
  });

  it('logs nothing when the dialog closes without an import', async () => {
    const calls = postLog();
    const bodies = serveImport();
    await open();
    await toFiles();
    expect(screen.getByText(/These references go to your search in Embase of/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: 'Where the references came from'})).toBeNull();
    await closeDialog();
    noDialog();
    expect(calls.count + bodies.length).toBe(0);
    expect(query()).toHaveValue(MARKER);
    await waitFor(() => expect(button('Add file')).toHaveFocus());
  });

  it('sends the draft and its count first, then only the id; says how many are in until all are', async () => {
    const bodies = serveImport();
    let imported = 500;
    serveSearches(() => (bodies.length ? [searchRow({id: 'new', imported, reported_count: 812})] : []));
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles('812');
    await importFile();
    await screen.findByText('1 imported');
    expect(bodies[0].search).toEqual({source: 'embase', searched_on: TODAY, query_text: MARKER, reported_count: 812});
    await closeDialog();
    expect(await inPanel().findByText('500 of 812 imported')).toBeInTheDocument();

    await userEvent.click(button('Add another file'));
    imported = 812;
    await importFile('b.ris', FILE.replace('Study 1', 'Study 2'));
    await screen.findByText('1 imported');
    expect(bodies[1].search).toEqual({id: 'new', source: 'embase'});
    await closeDialog();
    expect(await inPanel().findByText('812 imported')).toBeInTheDocument();
    expect(inPanel().queryByRole('button', {name: 'Add another file'})).toBeNull();
    await userEvent.click(button('Close'));
    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).toHaveFocus());
    await waitFor(() => expect(noPanel()).toBeNull());
    expect(screen.queryByRole('button', {name: 'Leave without saving'})).toBeNull();
  });

  it('gives the focus to the panel when the first file made the search and the dialog closes', async () => {
    serveImport();
    await open();
    await toFiles();
    await importFile();
    await screen.findByText('1 imported');
    await closeDialog();
    await waitFor(noDialog);
    await waitFor(() => expect(inPanel().getByRole('heading', {name: OPEN})).toHaveFocus());
  });

  it('gives the focus back to Add another file while records are missing', async () => {
    const bodies = serveImport();
    serveSearches(() => (bodies.length ? [searchRow({id: 'new', imported: 1})] : []));
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles('812');
    await importFile();
    await screen.findByText('1 imported');
    await closeDialog();
    await waitFor(noDialog);
    await userEvent.click(button('Add another file'));
    await screen.findByRole('dialog');
    await closeDialog();
    await waitFor(() => expect(button('Add another file')).toHaveFocus());
  });

  it("gives the focus back to the row's menu, or to the row once that is gone", async () => {
    let row = searchRow({imported: 1});
    serveImport({joins: {...ref, id: 's1'}});
    serveSearches(() => [row]);
    renderSearch();
    const item = within(await screen.findByRole('region', {name: 'Databases'})).getByRole('listitem');
    const menu = within(item).getByRole('button', {name: 'More actions'});
    await rowAction('Add file');
    await screen.findByRole('dialog');
    await closeDialog();
    await waitFor(() => expect(menu).toHaveFocus());

    await rowAction('Add file');
    await screen.findByRole('dialog');
    // Withdrawn by someone else meanwhile.
    row = searchRow({withdrawn_at: '2026-12-02T10:00:00Z', withdrawn_by_name: 'Ana'});
    await importFile();
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    await closeDialog();
    await waitFor(() => expect(document.querySelector('[data-search-id="s1"]')).toHaveFocus());
  });

  it('after a lost answer asks to look for the search in the list, and keeps the form for one that is not', async () => {
    // The server saved the search and the answer was lost.
    const bodies = serveImport({failures: {1: 504}});
    let rows: SearchRow[] = [];
    const reads = serveSearches(() => rows);
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles();
    const release = reads.hold();
    await importFile();
    await screen.findByText(/Broke\./);
    await closeDialog();
    await waitFor(noDialog);
    expect(inPanel().queryByText(/Check whether this search is already in the list/)).toBeNull();
    // Add file waits for the list, so the focus goes to the panel.
    await waitFor(() => expect(inPanel().getByRole('heading', {name: OPEN})).toHaveFocus());
    rows = [searchRow({id: 'new', imported: 1, reported_count: null})];
    await act(async () => release());
    expect(
      await inPanel().findByText(
        'No answer came back. Check whether this search is already in the list: if it is, add the file on its row. If it is not, add it here.',
      ),
    ).toBeInTheDocument();
    expect(await rowActions('new')).toContain('Add file');
    expect(button('Add file')).toBeEnabled();
    expect(query()).toHaveValue(MARKER);
    expect(bodies).toHaveLength(1);
  });

  it('a first file that stopped has already made the search', async () => {
    // Two batches of records: the second one breaks.
    const many = Array.from({length: 600}, (_, i) => `TY  - JOUR\nTI  - Study ${i}\nER  - \n`).join('');
    const bodies = serveImport({failures: {2: 500}});
    await open();
    await toFiles();
    await importFile('a.ris', many);
    await screen.findByText(/Broke\./);
    await closeDialog();
    await userEvent.click(button('Add another file'));
    await importFile('b.ris');
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2].search).toEqual({id: 'new', source: 'embase'});
  });

  it('a lost first answer closes the way to a second search', async () => {
    const bodies = serveImport({failures: {1: 504}});
    let rows: SearchRow[] = [];
    const reads = serveSearches(() => rows);
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles();
    const release = reads.hold();
    await importFile();
    await screen.findByText(/Broke\./);
    // Another file in the same dialog would make a second search.
    await userEvent.upload(
      document.getElementById('ris-file-input') as HTMLInputElement,
      new File([FILE.replace('Study 1', 'Study 2')], 'b.ris'),
    );
    expect(await screen.findByRole('button', {name: /^Import \d/})).toBeDisabled();
    await closeDialog();
    // Escape asks of a picked file that was not imported.
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Close'}));
    await waitFor(noDialog);
    expect(inPanel().getByText(/^No answer came back/)).toBeInTheDocument();
    expect(button('Add file')).toBeDisabled();
    rows = [searchRow({id: 'new', imported: 1, reported_count: null})];
    await act(async () => release());
    await waitFor(() => expect(button('Add file')).toBeEnabled());
    expect(await rowActions('new')).toContain('Add file');
    expect(bodies).toHaveLength(1);
  });

  it('a refusal after a lost answer keeps the way to a second search closed', async () => {
    const bodies = serveImport({failures: {1: 504, 2: 429}});
    await open();
    await toFiles();
    await importFile();
    await userEvent.click(await screen.findByRole('button', {name: 'Continue'}));
    await waitFor(() => expect(bodies).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Continue'})).toBeEnabled());
    await userEvent.upload(
      document.getElementById('ris-file-input') as HTMLInputElement,
      new File([FILE.replace('Study 1', 'Study 2')], 'b.ris'),
    );
    expect(await screen.findByRole('button', {name: /^Import \d/})).toBeDisabled();
    expect(screen.getByText(/^No answer came back/, {selector: '[role="dialog"] *'})).toBeInTheDocument();
  });

  it('once the list is read without the lost search, another file can be imported', async () => {
    const bodies = serveImport({failures: {1: 504}});
    await open();
    await toFiles();
    await importFile();
    await screen.findByText(/Broke\./);
    await closeDialog();
    await waitFor(() => expect(button('Add file')).toBeEnabled());
    await userEvent.click(button('Add file'));
    await screen.findByRole('dialog');
    await importFile('b.ris', FILE.replace('Study 1', 'Study 2'));
    await screen.findByText('1 imported');
    expect(bodies[1].search).toEqual({source: 'embase', searched_on: TODAY, query_text: MARKER});
  });

  it('a file of another search leaves the panel open and says where it is', async () => {
    serveImport({joins: {id: 'old', source: 'scopus', source_label: null, searched_on: '2026-12-01'}});
    await open();
    await toFiles();
    await importFile();
    expect(
      await screen.findByText(/already belongs to a search in Scopus of Dec 1, 2026\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/The search text you wrote was not saved\./)).toBeInTheDocument();
    await closeDialog();
    expect(button('Add file')).toBeEnabled();
    expect(query()).toHaveValue(MARKER);
    expect(inPanel().queryByRole('button', {name: 'Add another file'})).toBeNull();
  });

  it('goes on from the row with the same file', async () => {
    const many = Array.from({length: 600}, (_, i) => `TY  - JOUR\nTI  - Study ${i}\nER  - \n`).join('');
    const bodies = serveImport({failures: {2: 500}});
    serveSearches(() => (bodies.length ? [searchRow({id: 'new', imported: 500, reported_count: 600})] : []));
    renderSearch(LOG_PATH);
    await screen.findByRole('region', {name: OPEN});
    await toFiles('600');
    await importFile('a.ris', many);
    await screen.findByText(/Broke\./);
    await closeDialog();
    await userEvent.click(button('Close'));
    await waitFor(() => expect(document.querySelector('[data-search-id="new"]')).not.toBeNull());
    await rowAction('Add file', 'new');
    await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, new File([many], 'a.ris'));
    await userEvent.click(await screen.findByRole('button', {name: 'Continue'}));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2].sync_run_id).toBe('r1');
  });
});
