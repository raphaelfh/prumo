/** The RIS dialog and the search of a file: where it came from, and a file the project already has. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import type {ComponentProps} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

vi.mock('@/lib/search/guessSource', async (original) => {
  const real = await original<typeof import('@/lib/search/guessSource')>();
  return {...real, bvsDatabaseCounts: vi.fn(real.bvsDatabaseCounts)};
});

import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {bvsDatabaseCounts} from '@/lib/search/guessSource';
import {server} from '@/test/mocks/server';
import type {components} from '@/types/api/schema';

type Body = components['schemas']['RisImportRequest'];
type Seen = components['schemas']['RisFileSeen'];
type SearchRef = components['schemas']['SearchRunRef'];

const URL = '*/api/v1/projects/:projectId/articles/import/ris';
const EMBASE_FILE = 'TY  - JOUR\nTI  - Study 1\nUR  - https://www.embase.com/search/results?id=L1\nER  - \n';
const PLAIN_FILE = 'TY  - JOUR\nTI  - Study 1\nER  - \n';
const NOT_SEEN: Seen = {imported_at: null, file_name: null, search: null};
const IN_EMBASE: SearchRef = {id: 's1', source: 'embase', source_label: null, searched_on: '2026-12-01'};
const SEEN: Seen = {imported_at: '2026-12-12T12:00:00Z', file_name: 'refs.ris', search: IN_EMBASE};
const SEEN_TEXT = /^This file was imported on Dec 12, 2026\. Importing it again adds only references/;
const JOINED_TEXT = 'This file already belongs to a search in Embase of Dec 1, 2026. Its references stay there.';
const TEXT_NOT_SAVED = 'The search text you wrote was not saved.';

const serverError = (status: number) =>
  HttpResponse.json({ok: false, error: {code: 'X', message: 'Refused.'}}, {status});

/** Answers the check of the file with each value in turn, the last one again and again. */
function serveSeen(...answers: Array<Seen | number>) {
  const hashes: Array<string | null> = [];
  server.use(
    http.get(`${URL}/seen`, ({request}) => {
      const answer = answers[Math.min(hashes.length, answers.length - 1)];
      hashes.push(new globalThis.URL(request.url).searchParams.get('sha256'));
      return typeof answer === 'number' ? serverError(answer) : HttpResponse.json({ok: true, data: answer});
    }),
  );
  return hashes;
}

/** What the test that runs leaves to be ended: the checks it holds, and the clients of its dialogs. */
const gates = new Set<() => void>();
const clients = new Set<QueryClient>();

/** Holds the first check of a file until `first()`, which answers it with `held`; the others get `next` at once. */
function holdSeen(held: Seen, next: Seen) {
  let asked = 0;
  let answered = false;
  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  gates.add(open);
  server.use(
    http.get(`${URL}/seen`, async () => {
      asked += 1;
      if (asked > 1) return HttpResponse.json({ok: true, data: next});
      await gate;
      answered = true;
      return HttpResponse.json({ok: true, data: held});
    }),
  );
  return {
    asked: () => asked,
    first: async () => {
      open();
      await waitFor(() => expect(answered).toBe(true));
      // Past the answer: the client has read it and React has rendered.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    },
  };
}

/** Answers every batch with this search, except the first ones, which fail with these statuses. */
function answerImport(search: SearchRef | null, existed: boolean, failures: number[]) {
  const bodies: Body[] = [];
  server.use(
    http.post(URL, async ({request}) => {
      bodies.push((await request.json()) as Body);
      const failure = failures[bodies.length - 1];
      if (failure) return serverError(failure);
      return HttpResponse.json({
        ok: true,
        data: {sync_run_id: 'r1', created: 1, skipped: 0, failed: [], search, search_existed: existed},
      });
    }),
  );
  return bodies;
}

/** The import joins this search, or without one there is none. */
const serveImport = (search: SearchRef | null = null, ...failures: number[]) =>
  answerImport(search, search !== null, failures);

/** The import makes this search. */
const serveNewSearch = (search: SearchRef, ...failures: number[]) => answerImport(search, false, failures);

function setup(extra: Partial<ComponentProps<typeof RISImportDialog>> = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  clients.add(client);
  const dialog = (open: boolean) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RISImportDialog open={open} onOpenChange={vi.fn()} projectId="p1" onPubmedFile={vi.fn()} {...extra}/>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(dialog(true));
  return {setOpen: (open: boolean) => view.rerender(dialog(open))};
}

async function pick(text: string) {
  await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, new File([text], 'refs.ris'));
  await screen.findByText(/references? found/);
}
const source = () => screen.getByRole('combobox', {name: 'Where the references came from'});
const noSource = () => screen.queryByRole('combobox', {name: 'Where the references came from'});
async function choose(name: string) {
  await userEvent.click(source());
  await userEvent.click(await screen.findByRole('option', {name}));
}
const setDate = (value: string) =>
  fireEvent.change(screen.getByLabelText('Date of the search'), {target: {value}});
const importButton = () => screen.getByRole('button', {name: /^Import 1/});
const runImport = async () => {
  await userEvent.click(importButton());
  await screen.findByText('1 imported');
};

beforeEach(() => {
  serveSeen(NOT_SEEN);
});

// A check still on its way when a test ends would be answered, and counted, by the handler of the next test.
// Runs before the cleanup of `setup.ts`: hooks after a test run last registered first.
afterEach(async () => {
  gates.forEach((open) => open());
  gates.clear();
  const asking = [...clients];
  clients.clear();
  await waitFor(() => asking.forEach((client) => expect(client.isFetching()).toBe(0)));
});

describe('RISImportDialog and the search of a file', () => {
  it('a guessed source can be changed', async () => {
    const bodies = serveImport();
    setup();
    await pick(EMBASE_FILE);
    expect(source()).toHaveTextContent('Embase');

    await choose('Scopus');
    await runImport();

    expect(bodies[0].search).toEqual({source: 'scopus', searched_on: expect.stringMatching(/^\d{4}-\d\d-\d\d$/)});
  });

  it.each([
    ['a file imported again to name its source says so', false, 'Embase recorded as the source of 1 reference'],
    ['a file whose search was there already records nothing', true, null],
  ])('%s', async (_what, existed, said) => {
    const search = {id: 's1', source: 'embase', source_label: null, searched_on: '2026-03-01'};
    server.use(
      http.post(URL, () =>
        HttpResponse.json({
          ok: true,
          data: {sync_run_id: 'r1', created: 0, skipped: 1, failed: [], search, search_existed: existed},
        }),
      ),
    );
    setup();
    await pick(EMBASE_FILE);
    await userEvent.click(importButton());

    await screen.findByText(/^1 copy left out/);
    if (said) expect(screen.getByText(said)).toBeInTheDocument();
    else expect(screen.queryByText(/recorded as the source/)).toBeNull();
  });

  const bvs = (db: string, n: number) =>
    `TY  - JOUR\nTI  - Study\nDP  - https://pesquisa.bvsalud.org\nDB  - ${db}\nER  - \n`.repeat(n);
  const pickAny = async (text: string) => {
    await userEvent.upload(document.getElementById('ris-file-input') as HTMLInputElement, new File([text], 'refs.ris'));
    await screen.findByText(/references? found/);
  };
  const mixed = () => screen.queryByText(/^This file mixes databases/);

  it('item 1: says which databases a BVS file mixes, three named and the rest counted', async () => {
    setup();
    await pickAny(bvs('BINACIS', 3) + bvs('LILACS', 1200) + bvs('IBECS', 2) + bvs('MEDLINE', 5) + bvs('CUMED', 1));

    expect(mixed()).toHaveTextContent(
      'This file mixes databases: LILACS 1,200, MEDLINE 5, BINACIS 3 and 2 more (3 references). To report LILACS alone, filter by LILACS in the portal and export again.',
    );
    expect(mixed()).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', {name: /^Import 1,211/})).toBeInTheDocument();
  });

  it('item 1: names two databases, and does not speak of LILACS when the file has none', async () => {
    setup();
    await pickAny(bvs('MEDLINE', 2) + bvs('BINACIS', 1));

    expect(mixed()).toHaveTextContent(
      'This file mixes databases: MEDLINE 2, BINACIS 1. To report one database alone, filter by it in the portal and export again.',
    );
  });

  it('item 1: counts the databases once per file, not on every key', async () => {
    setup();
    vi.mocked(bvsDatabaseCounts).mockClear();
    await pickAny(bvs('MEDLINE', 2) + bvs('BINACIS', 1));
    await choose('Scopus');
    await userEvent.type(screen.getAllByRole('textbox')[0], 'asthma');
    expect(bvsDatabaseCounts).toHaveBeenCalledTimes(1);
    expect(mixed()).toBeInTheDocument();
  });

  it('item 1: says nothing of one database', async () => {
    setup();
    await pickAny(bvs('LILACS', 2));
    expect(mixed()).not.toBeInTheDocument();
  });

  it('waits for the source, and without one the body has no search key', async () => {
    const bodies = serveImport();
    setup();
    await pick(PLAIN_FILE);
    expect(source()).toHaveTextContent('Choose a source');
    expect(importButton()).toBeDisabled();
    expect(importButton()).toHaveAccessibleDescription('Say where the references came from.');

    await choose('Several databases / not recorded');
    await runImport();

    expect(bodies[0]).not.toHaveProperty('search');
    expect(noSource()).toBeNull();
  });

  it('other needs a name', async () => {
    const bodies = serveImport();
    setup();
    await pick(PLAIN_FILE);

    await choose('Other');
    expect(importButton()).toBeDisabled();
    expect(importButton().parentElement).toHaveTextContent('Write the name of the source.');

    await userEvent.type(screen.getByLabelText('Name of the source'), 'PsycINFO');
    expect(screen.queryByText('Write the name of the source.')).toBeNull();
    await runImport();
    expect(bodies[0].search).toMatchObject({source: 'other', source_label: 'PsycINFO', kind: 'database'});
  });

  it('a search needs a date', async () => {
    setup();
    await pick(EMBASE_FILE);

    await userEvent.clear(screen.getByLabelText('Date of the search'));

    expect(importButton()).toBeDisabled();
    expect(screen.getByText('Pick the date of the search.')).toBeInTheDocument();
  });

  it('each file starts its own draft', async () => {
    setup();
    await pick(EMBASE_FILE);
    await choose('Scopus');

    await pick(PLAIN_FILE);
    expect(source()).toHaveTextContent('Choose a source');
  });
});

describe('RISImportDialog and a file the project has', () => {
  it('a known file is announced with its date', async () => {
    const hashes = serveSeen({...SEEN, search: null});
    setup();
    await pick(PLAIN_FILE);

    expect(await screen.findByText(SEEN_TEXT)).toBeInTheDocument();
    expect(screen.getByText(SEEN_TEXT)).toHaveClass('wrap-anywhere');
    expect(screen.queryByText(/Its references stay under/)).toBeNull();
    expect(hashes).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });

  it('a known file with a search keeps it', async () => {
    serveSeen(SEEN);
    const bodies = serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);

    expect(await screen.findByText(/Its references stay under Embase\./)).toBeInTheDocument();
    expect(noSource()).toBeNull();
    await runImport();

    expect(bodies[0]).not.toHaveProperty('search');
    // It was said before the import.
    expect(screen.queryByText(JOINED_TEXT)).toBeNull();
  });

  it('a known file without a live search shows the fields', async () => {
    serveSeen({...SEEN, search: null});
    const bodies = serveImport();
    setup();
    await pick(EMBASE_FILE);
    await screen.findByText(SEEN_TEXT);

    expect(source()).toHaveTextContent('Embase');
    await runImport();
    expect(bodies[0].search).toMatchObject({source: 'embase'});
  });

  it('the result says which search the file joined', async () => {
    serveSeen(500);
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    await choose('Scopus');

    await runImport();

    expect(screen.getByText(JOINED_TEXT)).toBeInTheDocument();
    expect(screen.getByText(JOINED_TEXT)).toHaveClass('wrap-anywhere');
  });

  it('says it too when no source was named', async () => {
    serveSeen(500);
    serveImport(IN_EMBASE);
    setup();
    await pick(PLAIN_FILE);
    await choose('Several databases / not recorded');

    await runImport();

    expect(screen.getByText(JOINED_TEXT)).toBeInTheDocument();
  });

  it('compares the name of an other source', async () => {
    serveImport({...IN_EMBASE, source: 'other', source_label: 'CINAHL'});
    setup();
    await pick(PLAIN_FILE);
    await choose('Other');
    await userEvent.type(screen.getByLabelText('Name of the source'), 'PsycINFO');

    await runImport();

    expect(screen.getByText(/already belongs to a search in CINAHL of Dec 1, 2026\./)).toBeInTheDocument();
  });

  it('says it with the date kept when only the date differs, and that the text was not saved', async () => {
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    setDate('2026-12-10');
    await userEvent.type(screen.getByLabelText('Search text (optional)'), 'pain');

    await runImport();

    expect(screen.getByText(`${JOINED_TEXT} ${TEXT_NOT_SAVED}`)).toBeInTheDocument();
  });

  it('says nothing of a text when none was written', async () => {
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    setDate('2026-12-10');

    await runImport();

    expect(screen.getByText(JOINED_TEXT)).toBeInTheDocument();
  });

  it('says nothing when the search joined is what was sent and no text was written', async () => {
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    setDate(IN_EMBASE.searched_on);

    await runImport();

    expect(screen.queryByText(/already belongs to a search/)).toBeNull();
    expect(screen.queryByText(new RegExp(TEXT_NOT_SAVED))).toBeNull();
  });

  it('says that a written text was not saved, though the source and the date match', async () => {
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    setDate(IN_EMBASE.searched_on);
    await userEvent.type(screen.getByLabelText('Search text (optional)'), 'pain');

    await runImport();

    expect(screen.getByText(`${JOINED_TEXT} ${TEXT_NOT_SAVED}`)).toBeInTheDocument();
  });

  it.each(['', 'pain'])('says nothing of a search this import made (text "%s")', async (text) => {
    serveNewSearch(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    setDate(IN_EMBASE.searched_on);
    if (text) await userEvent.type(screen.getByLabelText('Search text (optional)'), text);

    await runImport();

    expect(screen.queryByText(/already belongs to a search/)).toBeNull();
    expect(screen.queryByText(new RegExp(TEXT_NOT_SAVED))).toBeNull();
  });

  it.each([500, 404])('a failed check never blocks the import (%i)', async (status) => {
    const hashes = serveSeen(status);
    serveImport();
    setup();
    await pick(EMBASE_FILE);
    await waitFor(() => expect(hashes).toHaveLength(1));

    expect(screen.queryByRole('alert')).toBeNull();
    await runImport();
    expect(screen.queryByText(/This file was imported on/)).toBeNull();
  });

  it('a late answer for a file that was replaced shows nothing', async () => {
    const release = holdSeen(SEEN, NOT_SEEN);
    setup();
    await pick(EMBASE_FILE);
    await waitFor(() => expect(release.asked()).toBe(1));
    await pick(PLAIN_FILE);
    await waitFor(() => expect(release.asked()).toBe(2));

    await release.first();

    expect(screen.queryByText(/This file was imported on/)).toBeNull();
    expect(source()).toHaveTextContent('Choose a source');
  });

  it('an import started while the check is pending keeps its search, and says which one it joined', async () => {
    const release = holdSeen(SEEN, SEEN);
    const bodies = serveImport(IN_EMBASE, 500);
    setup();
    await pick(EMBASE_FILE);
    await waitFor(() => expect(release.asked()).toBe(1));
    await choose('Scopus');
    await userEvent.click(importButton());
    await screen.findByRole('button', {name: 'Continue'});

    await release.first();

    expect(screen.queryByText(/This file was imported on/)).toBeNull();
    expect(source()).toHaveTextContent('Scopus');
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}));
    expect(await screen.findByText(JOINED_TEXT)).toBeInTheDocument();
    expect(bodies[1].search).toEqual(bodies[0].search);
  });

  it('the notice does not show for the import just made', async () => {
    const hashes = serveSeen(NOT_SEEN, SEEN);
    serveImport(IN_EMBASE);
    setup();
    await pick(EMBASE_FILE);
    await waitFor(() => expect(hashes).toHaveLength(1));

    await runImport();
    await waitFor(() => expect(hashes).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/This file was imported on/)).toBeNull();

    await pick(EMBASE_FILE);
    expect(await screen.findByText(SEEN_TEXT)).toBeInTheDocument();
  });
});

describe('RISImportDialog going on with a search', () => {
  it.each([
    ['made', serveNewSearch, 0],
    ['joined', serveImport, 1],
  ])('after Continue, a search that was %s is told as such', async (_, serve, told) => {
    serve(IN_EMBASE, 500);
    setup();
    await pick(EMBASE_FILE);
    setDate(IN_EMBASE.searched_on);
    await userEvent.type(screen.getByLabelText('Search text (optional)'), 'pain');
    await userEvent.click(importButton());
    await userEvent.click(await screen.findByRole('button', {name: 'Continue'}));
    await screen.findByText('1 imported');

    expect(screen.queryAllByText(`${JOINED_TEXT} ${TEXT_NOT_SAVED}`)).toHaveLength(told);
  });

  it('Continue sends the search of the first press, also after the dialog was closed', async () => {
    const bodies = serveImport(null, 500);
    const {setOpen} = setup();
    await pick(EMBASE_FILE);
    await choose('Scopus');
    await userEvent.type(screen.getByLabelText('Search text (optional)'), 'pain');
    await userEvent.click(importButton());
    await screen.findByRole('button', {name: 'Continue'});
    // The lost answer may have named the search already.
    expect(source()).toBeDisabled();

    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    setOpen(false);
    setOpen(true);
    await pick(EMBASE_FILE);
    expect(source()).toHaveTextContent('Scopus');
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}));
    await screen.findByText('1 imported');

    expect(bodies[1].search).toEqual(bodies[0].search);
    expect(bodies[1].search).toMatchObject({source: 'scopus', query_text: 'pain'});
  });

  it('a search the server refused can be corrected', async () => {
    const bodies = serveImport(null, 422);
    setup();
    await pick(EMBASE_FILE);
    await userEvent.click(importButton());
    await screen.findByRole('button', {name: 'Continue'});

    await choose('Scopus');
    await userEvent.click(screen.getByRole('button', {name: 'Continue'}));
    await screen.findByText('1 imported');

    expect(bodies[1].search).toMatchObject({source: 'scopus'});
  });

  it('stays locked when a refusal follows an answer that was lost', async () => {
    const bodies = serveImport(null, 500, 422, 422);
    setup();
    await pick(EMBASE_FILE);
    await userEvent.click(importButton());
    await screen.findByText(/The last batch may be in too/);

    // Refused twice more: the first attempt may still have saved the search.
    for (const attempts of [2, 3]) {
      await userEvent.click(screen.getByRole('button', {name: 'Continue'}));
      await waitFor(() => expect(bodies).toHaveLength(attempts));
      await waitFor(() => expect(screen.getByRole('button', {name: 'Continue'})).toBeEnabled());
      expect(source()).toBeDisabled();
    }
  });
});

describe('RISImportDialog for a search that is given', () => {
  const draft = {source: 'embase', searched_on: '2026-12-01'} as const;
  const given = (search: components['schemas']['ImportSearch'] = draft) => {
    const onSearch = vi.fn();
    const onAnswerLost = vi.fn();
    setup({forSearch: {search, name: 'Embase', searchedOn: '2026-12-01'}, onSearch, onAnswerLost});
    return {onSearch, onAnswerLost};
  };

  it('has no fields, names the search and sends it as given', async () => {
    const bodies = serveNewSearch(IN_EMBASE);
    const {onSearch, onAnswerLost} = given();
    await pick(EMBASE_FILE);
    expect(noSource()).toBeNull();
    expect(screen.getByText('These references go to your search in Embase of Dec 1, 2026.')).toBeInTheDocument();
    await runImport();
    expect(bodies[0].search).toEqual(draft);
    expect(onSearch).toHaveBeenCalledWith(IN_EMBASE);
    expect(onAnswerLost).not.toHaveBeenCalled();
  });

  it.each([
    [500, 1],
    [422, 0],
  ])('says an answer was lost only when the server did not refuse (%i)', async (status, lost) => {
    serveNewSearch(IN_EMBASE, status);
    const {onSearch, onAnswerLost} = given();
    await pick(EMBASE_FILE);
    await userEvent.click(importButton());
    await screen.findByRole('alert');
    expect(onAnswerLost).toHaveBeenCalledTimes(lost);
    expect(onSearch).not.toHaveBeenCalled();
  });

  it('does not report a search the file was in already', async () => {
    serveImport({...IN_EMBASE, id: 'other-one', source: 'scopus'});
    const {onSearch} = given();
    await pick(EMBASE_FILE);
    await runImport();
    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByText(/already belongs to a search in Scopus/)).toBeInTheDocument();
  });

  it('says nothing of a known file that is in this search', async () => {
    const check = holdSeen(SEEN, SEEN);
    given({id: 's1', source: 'embase'});
    await pick(EMBASE_FILE);
    await waitFor(() => expect(check.asked()).toBe(1));
    await check.first();
    expect(screen.queryByText(SEEN_TEXT)).toBeNull();
  });

  it('shows the notice when the file is in another search', async () => {
    serveSeen(SEEN);
    given({id: 'mine', source: 'embase'});
    await pick(EMBASE_FILE);
    expect(await screen.findByText(SEEN_TEXT)).toBeInTheDocument();
  });
});
