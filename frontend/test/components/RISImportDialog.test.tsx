import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';
import openapi from '@/types/api/openapi.json';

const URL = '*/api/v1/projects/:projectId/articles/import/ris';
const ok = (data: object) => HttpResponse.json({ok: true, data: {sync_run_id: 'r1', ...data}});
const forbidden = () =>
  HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Reviewer role required'}}, {status: 403});
type Body = {first_index: number; sync_run_id?: string; file?: {import_id: string}; records: unknown[]};
/** A record that says where it came from, so that nobody has to choose the source. */
const FROM_EMBASE = 'UR  - https://www.embase.com/record\nER  - \n';
const RIS = (n: number) =>
  Array.from({length: n}, (_, i) => `TY  - JOUR\nTI  - Study ${i + 1}\n${FROM_EMBASE}`).join('\n');

const onPubmedFile = vi.fn();

function setup(onImportComplete = vi.fn(), onOpenChange = vi.fn()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const dialog = (open: boolean) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <RISImportDialog open={open} onOpenChange={onOpenChange} projectId="p1" onImportComplete={onImportComplete} onPubmedFile={onPubmedFile}/>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(dialog(true));
  const setOpen = (open: boolean) => view.rerender(dialog(open));
  return {invalidate, onImportComplete, onOpenChange, setOpen};
}

const fileInput = () => document.getElementById('ris-file-input') as HTMLInputElement;
const risFile = (text: BlobPart, name = 'refs.ris') => new File([text], name, {type: 'text/plain'});
const upload = (file: File) => userEvent.upload(fileInput(), file);
/** A file whose read ends only when the test says so. */
function slowFile(text: string, name: string) {
  const file = risFile(text, name);
  let finish = () => {};
  file.arrayBuffer = () =>
    new Promise((resolve) => (finish = () => resolve(new TextEncoder().encode(text).buffer as ArrayBuffer)));
  return {file, finish: () => finish()};
}
const importButton = (n: string) => screen.getByRole('button', {name: new RegExp(`^Import ${n}`)});
const failure = () =>
  HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'Server broke.'}}, {status: 500});
/** Answers each batch as created in full, except the calls listed in `failAt` (from 1). */
function serveBatches(...failAt: number[]) {
  const bodies: Body[] = [];
  server.use(
    http.post(URL, async ({request}) => {
      const body = (await request.json()) as Body;
      bodies.push(body);
      return failAt.includes(bodies.length) ? failure() : ok({created: body.records.length, skipped: 0, failed: []});
    }),
  );
  return bodies;
}

async function pick(n: number) {
  await upload(risFile(RIS(n)));
  await screen.findByText(/references? found/);
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  server.use(http.get(`${URL}/seen`, () => HttpResponse.json({ok: true, data: {imported_at: null, file_name: null, search: null}})));
});

/** Lets the digest of a finished read resolve. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe('RISImportDialog write path', () => {
  it('sends the parsed records, shows created/skipped, offers Go to Screening and invalidates', async () => {
    let body: {records: Array<{title: string}>} | null = null;
    server.use(
      http.post(URL, async ({request}) => {
        body = (await request.json()) as typeof body;
        return ok({created: 2, skipped: 1, failed: []});
      }),
    );
    const {invalidate, onImportComplete} = setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 copy left out: its study is already in the project or earlier in this file')).toBeInTheDocument();
    expect(body!.records.map((r) => r.title)).toEqual(['Study 1', 'Study 2', 'Study 3']);
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toHaveAttribute('href', expect.stringContaining('tab=screening'));
    expect(onImportComplete).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
  });

  it('a partial failure lists the failed rows and keeps the created ones', async () => {
    server.use(http.post(URL, () => ok({created: 2, skipped: 0, failed: [{index: 1, title: 'Study 2', reason: 'MISSING_TITLE', fields: []}]})));
    setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText(/Line 6: Study 2/)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toBeInTheDocument();
  });

  it('names the rows skipped for a field over its cap and the field, and keeps the created ones', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 2,
          skipped: 0,
          failed: [{index: 2, title: 'Study 3', reason: 'FIELD_TOO_LONG', fields: ['abstract', 'journal_title']}],
        }),
      ),
    );
    setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Line 11: Study 3 (too long, not imported: abstract, journal)')).toBeInTheDocument();
  });

  it('says in one line how many came in without a field that was too long, and which fields', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 2,
          skipped: 0,
          failed: [{index: 2, title: 'Study 3', reason: 'FIELD_TOO_LONG', fields: ['title']}],
          left_out: [
            {index: 0, title: 'Study 1', fields: ['abstract', 'journal_title']},
            {index: 1, title: 'Study 2', fields: ['abstract']},
          ],
        }),
      ),
    );
    setup();
    await pick(3);

    await userEvent.click(importButton('3'));

    expect(await screen.findByText('2 imported without text that was too long: abstract, journal')).toBeInTheDocument();
    expect(screen.getByText('2 imported')).toBeInTheDocument();
    // The refused one stays as it was.
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Line 11: Study 3 (too long, not imported: title)')).toBeInTheDocument();
  });

  it('says nothing of long fields when none was left out', async () => {
    serveBatches();
    setup();
    await pick(2);
    await userEvent.click(importButton('2'));
    await screen.findByText('2 imported');
    expect(screen.queryByText(/too long/)).toBeNull();
  });

  it('a preview title without spaces can wrap', async () => {
    setup();
    await upload(risFile(`TY  - JOUR\nTI  - ${'x'.repeat(59)}\nER  - \n`));
    expect((await screen.findByText(/^1\. x+$/)).closest('ul')).toHaveClass('wrap-anywhere');
  });

  it('shows every row when nothing could be imported', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 0,
          skipped: 0,
          failed: [
            {index: 0, title: 'Study 1', reason: 'FIELD_TOO_LONG', fields: ['abstract']},
            {index: 1, title: '', reason: 'MISSING_TITLE', fields: []},
          ],
        }),
      ),
    );
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByText('2 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Line 1: Study 1 (too long, not imported: abstract)')).toBeInTheDocument();
    expect(screen.getByText('Line 6: No title (no title)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
  });

  it('offers no Go to Screening when nothing was created', async () => {
    server.use(http.post(URL, () => ok({created: 0, skipped: 3, failed: []})));
    const {onImportComplete} = setup();
    await pick(3);
    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('3 copies left out: their studies are already in the project or earlier in this file')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('disables the trigger and Cancel while the request is in flight', async () => {
    server.use(http.post(URL, () => new Promise<never>(() => {})));
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    await waitFor(() => expect(screen.getByRole('button', {name: /Importing/})).toBeDisabled());
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
  });

  it('shows the server error, keeps the file and invalidates: a lost answer may hide a write', async () => {
    server.use(http.post(URL, forbidden));
    const {invalidate, onImportComplete} = setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Reviewer role required');
    // Outside the part that scrolls, next to the buttons.
    expect(alert.parentElement).toBe(screen.getByRole('dialog'));
    expect(screen.getByRole('button', {name: 'Continue'})).toBeEnabled();
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('keeps what a failed run created, invalidates, and goes on from the failed batch', async () => {
    const bodies: Body[] = [];
    server.use(
      http.post(URL, async ({request}) => {
        bodies.push((await request.json()) as Body);
        if (bodies.length === 2) return forbidden();
        return ok({created: bodies.length === 1 ? 500 : 1, skipped: 0, failed: []});
      }),
    );
    const {invalidate, onImportComplete} = setup();
    await pick(501);

    await userEvent.click(screen.getByRole('button', {name: /^Import 501/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
    expect(screen.getByText('500 imported')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(onImportComplete).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', {name: 'Continue'}));

    expect(await screen.findByText('501 imported')).toBeInTheDocument();
    expect(bodies[2]).toMatchObject({first_index: 500, sync_run_id: 'r1'});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a file imported to the end is sent from the start when picked again', async () => {
    const bodies: Body[] = [];
    server.use(
      http.post(URL, async ({request}) => {
        bodies.push((await request.json()) as Body);
        return ok({created: 0, skipped: 2, failed: []});
      }),
    );
    setup();

    for (const calls of [1, 2]) {
      await pick(2);
      await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));
      await screen.findByText('2 copies left out: their studies are already in the project or earlier in this file');
      expect(bodies).toHaveLength(calls);
    }
    expect(bodies[1].first_index).toBe(0);
    expect(bodies[1].file!.import_id).not.toBe(bodies[0].file!.import_id);
  });
});

describe('RISImportDialog telling what went in', () => {
  it('shows the progress', async () => {
    let calls = 0;
    server.use(
      http.post(URL, () => {
        calls += 1;
        return calls === 1 ? ok({created: 500, skipped: 0, failed: []}) : new Promise<never>(() => {});
      }),
    );
    setup();
    await pick(1200);

    await userEvent.click(importButton('1,200'));

    expect(await screen.findByText('500 of 1,200 references')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
    expect(screen.getByRole('button', {name: 'Select file'})).toBeDisabled();
    fireEvent.drop(screen.getByText('refs.ris'), {dataTransfer: {files: [risFile(RIS(1), 'other.ris')]}});
    expect(screen.queryByText('other.ris')).toBeNull();
  });

  it('a failed batch says which one and how many are in, and Continue goes on', async () => {
    const bodies = serveBatches(2);
    setup();
    await pick(1200);

    await userEvent.click(importButton('1,200'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Stopped at batch 2 of 3. 500 confirmed so far. The last batch may be in too; Continue checks it. prumo could not answer. Try again in a moment.',
    );
    expect(alert).not.toHaveTextContent('At least');
    expect(screen.getByText('500 imported')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();

    await userEvent.click(screen.getByRole('button', {name: 'Continue'}));

    expect(await screen.findByText('1,200 imported')).toBeInTheDocument();
    expect(bodies.map((b) => b.first_index)).toEqual([0, 500, 500, 1000]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Continue'})).toBeNull();
  });

  it('Continue after a failed first batch sends the same import id', async () => {
    const bodies = serveBatches(1);
    setup();
    await pick(2);

    await userEvent.click(importButton('2'));
    await userEvent.click(await screen.findByRole('button', {name: 'Continue'}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(bodies[1].file!.import_id).toBe(bodies[0].file!.import_id);
  });

  it('keeps the counts and the refused rows on screen while Continue runs', async () => {
    let calls = 0;
    server.use(
      http.post(URL, () => {
        calls += 1;
        if (calls === 1) {
          return ok({created: 499, skipped: 0, failed: [{index: 0, title: 'Study 1', reason: 'INSERT_FAILED', fields: []}]});
        }
        return calls === 2 ? failure() : new Promise<never>(() => {});
      }),
    );
    setup();
    await pick(501);
    await userEvent.click(importButton('501'));

    await userEvent.click(await screen.findByRole('button', {name: 'Continue'}));

    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByText('499 imported')).toBeInTheDocument();
    expect(screen.getByText('Line 1: Study 1 (could not be saved)')).toBeInTheDocument();
    // The dialog cannot close now, so nothing leads away from it.
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
  });

  it('a stopped import closes without asking: its progress is kept', async () => {
    serveBatches(2);
    const {onOpenChange} = setup();
    await pick(501);
    await userEvent.click(importButton('501'));

    await userEvent.click(await screen.findByRole('link', {name: 'Go to Screening'}));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks before it closes on a file not imported yet', async () => {
    const {onOpenChange} = setup();
    await pick(1);

    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));

    expect(screen.getByRole('alertdialog', {name: 'Close without importing?'})).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Keep it open'}));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Cancel'})).toHaveFocus());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(importButton('1')).toBeEnabled();

    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('another file never continues the first one', async () => {
    const bodies = serveBatches(2);
    const {setOpen} = setup();
    const expectFirstStopped = () => {
      expect(screen.getByText('500 imported')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: 'Continue'})).toBeEnabled();
      expect(screen.getByRole('alert')).toHaveTextContent('Stopped at batch 2 of 2');
    };
    const expectNothingOfFirst = () => {
      expect(screen.queryByText('500 imported')).toBeNull();
      expect(screen.queryByRole('button', {name: 'Continue'})).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    };
    await pick(501);
    await userEvent.click(importButton('501'));
    await screen.findByRole('alert');

    await pick(2);
    expectNothingOfFirst();
    await pick(501);
    expectFirstStopped();

    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    setOpen(false);
    setOpen(true);
    await pick(501);
    expectFirstStopped();

    await pick(2);
    expectNothingOfFirst();
    await userEvent.click(importButton('2'));
    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(bodies[2].first_index).toBe(0);
    expect(bodies[2].sync_run_id).toBeUndefined();
    expect(bodies[2].file!.import_id).not.toBe(bodies[0].file!.import_id);
  });

  it('takes a dropped file', async () => {
    setup();
    const area = screen.getByText('Drop a .ris file here, or select one');

    expect(fireEvent.dragOver(area, fileDrag())).toBe(false);
    fireEvent.drop(area, fileDrag());

    expect(await screen.findByText('3 references found. Preview:')).toBeInTheDocument();
    expect(screen.getByText('refs.ris')).toBeInTheDocument();
    expect(screen.queryByText('Drop a .ris file here, or select one')).toBeNull();
  });

  it('a drop with no file keeps the chosen one', async () => {
    setup();
    await pick(3);

    fireEvent.drop(screen.getByText('refs.ris'), {dataTransfer: {files: []}});

    expect(screen.getByText('refs.ris')).toBeInTheDocument();
    expect(importButton('3')).toBeEnabled();
  });

  it('a file with no record lists the lines it could not read next to the error', async () => {
    setup();
    await upload(risFile('TI  - Lost\nDO  - 10.1/x\n'));

    expect(await screen.findByRole('alert')).toHaveTextContent('No references found in this file.');
    expect(screen.getByText('2 lines could not be read')).toBeInTheDocument();
    expect(screen.getByText('Line 1: TI  - Lost', {normalizer: (s) => s})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^Import 0/})).toBeDisabled();
  });

  it('greys no file out, so each one is read or explained', () => {
    setup();
    expect(fileInput()).not.toHaveAttribute('accept');
  });

  it('hands a PubMed file over and starts empty again', async () => {
    setup();
    const nbib = risFile('PMID- 1\nTI  - A\n', 'set.nbib');
    await upload(nbib);
    await waitFor(() => expect(onPubmedFile).toHaveBeenCalledWith(nbib));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('set.nbib')).toBeNull();
  });

  it.each([
    ['refs.bib', '@article{a,\n title = {A}\n}', 'This file is BibTeX (.bib). prumo cannot read it.', 'EndNote: File > Export'],
    ['paper.pdf', '%PDF-1.7\nbinary', 'This file is a PDF, not a list of references.', 'Import the references first.'],
  ])('says what %s is and what to do, without its raw lines', async (name, text, what, how) => {
    setup();
    await upload(risFile(text, name));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(what);
    expect(alert).toHaveTextContent(how);
    expect(alert.parentElement).toBe(screen.getByRole('dialog'));
    expect(screen.queryByText(/could not be read$/)).toBeNull();
  });

  it('adds the results of all batches', async () => {
    const refusals = Array.from({length: 10}, (_, index) => ({index, title: `Study ${index}`, reason: 'INSERT_FAILED', fields: []}));
    let calls = 0;
    server.use(
      http.post(URL, () => {
        calls += 1;
        return calls === 1
          ? ok({created: 400, skipped: 90, failed: refusals})
          : ok({created: 300, skipped: 100, failed: []});
      }),
    );
    setup();
    await pick(900);

    await userEvent.click(importButton('900'));

    expect(await screen.findByText('700 imported')).toBeInTheDocument();
    expect(screen.getByText('190 copies left out: their studies are already in the project or earlier in this file')).toBeInTheDocument();
    expect(screen.getByText('10 could not be imported')).toBeInTheDocument();
  });

  it('lists a refused record with its file line and reason', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 1,
          skipped: 0,
          failed: [
            {index: 1, title: 'Study 2', reason: 'FIELD_TOO_LONG', fields: ['abstract']},
            {index: 2, title: '', reason: 'MISSING_TITLE', fields: []},
          ],
        }),
      ),
    );
    setup();
    const text = [
      'TY  - JOUR', 'TI  - Study 1', 'PY  - 2020', 'UR  - https://www.embase.com/record', 'ER  - ', '',
      'TY  - JOUR', 'TI  - Study 2', 'UR  - https://www.embase.com/record', 'ER  - ', '',
      'TY  - JOUR', 'UR  - https://www.embase.com/record', 'ER  - ',
    ].join('\n');
    await upload(risFile(text));
    await screen.findByText(/references? found/);

    await userEvent.click(importButton('3'));

    expect(await screen.findByText('Line 7: Study 2 (too long, not imported: abstract)')).toBeInTheDocument();
    expect(screen.getByText('Line 12: No title (no title)')).toBeInTheDocument();
  });

  it('lists the lines it could not read, before the import and after it', async () => {
    server.use(http.post(URL, () => ok({created: 1, skipped: 0, failed: []})));
    setup();
    await upload(risFile(`TY  - JOUR\nTI  - A\nTI- Broken\n${FROM_EMBASE}`));

    expect(await screen.findByText('1 line could not be read')).toBeInTheDocument();
    expect(screen.getByText('Line 3: TI- Broken')).toBeInTheDocument();

    await userEvent.click(importButton('1'));

    expect(await screen.findByText('1 imported')).toBeInTheDocument();
    expect(screen.getByText('1 line could not be read')).toBeInTheDocument();
    expect(screen.getByText('Line 3: TI- Broken')).toBeInTheDocument();
  });

  it('says when a file is not UTF-8', async () => {
    setup();
    await pick(1);
    expect(screen.queryByText(/not UTF-8/)).toBeNull();

    const bytes = new Uint8Array([...new TextEncoder().encode('TY  - JOUR\nTI  - Caf'), 0xe9, 0x0a]);
    await upload(risFile(bytes));

    expect(await screen.findByText(/^This file is not UTF-8\. It was read as windows-1252\./)).toBeInTheDocument();
  });

  it('a long list is cut', async () => {
    setup();
    await upload(risFile(['TY  - JOUR', ...Array.from({length: 300}, () => 'TI- bad'), 'ER  - '].join('\n')));

    expect(await screen.findByText('300 lines could not be read')).toBeInTheDocument();
    expect(screen.getAllByText(/^Line \d+: TI- bad$/)).toHaveLength(200);
    expect(screen.getByText('and 100 more')).toBeInTheDocument();
  });

  it('ignores a read that ends after another file was picked', async () => {
    setup();
    const slow = slowFile(RIS(7), 'slow.ris');
    await upload(slow.file);
    expect(screen.getByText('Reading the file…')).toBeInTheDocument();
    await pick(2);

    await act(async () => slow.finish());
    await settle();

    expect(screen.getByText('2 references found. Preview:')).toBeInTheDocument();
    expect(screen.queryByText(/7 reference/)).toBeNull();
  });

  it('ignores a read that ends after the dialog was closed', async () => {
    const {setOpen} = setup();
    const slow = slowFile(RIS(7), 'slow.ris');
    await upload(slow.file);
    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    setOpen(false);

    await act(async () => slow.finish());
    await settle();
    setOpen(true);

    expect(screen.queryByText(/references? found/)).toBeNull();
    expect(screen.queryByText('Reading the file…')).toBeNull();
  });
});

/** Imports one record that the server refuses for these fields. */
async function refuseFor(fields: string[]) {
  server.use(
    http.post(URL, () =>
      ok({created: 0, skipped: 0, failed: [{index: 0, title: 'Study 1', reason: 'FIELD_TOO_LONG', fields}]}),
    ),
  );
  setup();
  await pick(1);
  await userEvent.click(importButton('1'));
  return (await screen.findByText(/^Line 1: Study 1/)).textContent;
}

const fileDrag = (file = risFile(RIS(3))) => ({dataTransfer: {types: ['Files'], files: [file]}});
const zone = () => fileInput().parentElement as HTMLElement;

describe('RISImportDialog after the browser check', () => {
  it.each([
    [['abstract', 'ris_fields'], 'abstract'],
    [['ris_fields'], 'raw RIS fields'],
    [['url_landing'], 'link'],
    [['field_new_on_server', 'abstract'], 'field_new_on_server, abstract'],
  ])('names %j for a person', async (fields, named) => {
    expect(await refuseFor(fields)).toBe(`Line 1: Study 1 (too long, not imported: ${named})`);
  });

  it('has a name for every bounded field of a record', async () => {
    const bounded = Object.entries(openapi.components.schemas.RisArticleRecord.properties)
      .filter(([, schema]) => /"max(Length|Items|Properties)"/.test(JSON.stringify(schema)))
      .map(([name]) => name);
    expect(bounded).toContain('ris_fields');

    const row = await refuseFor(bounded);

    const named = row!.slice(row!.indexOf('imported: ') + 'imported: '.length, -1).split(', ');
    expect(row).not.toContain('_');
    expect(row).not.toContain('raw RIS fields');
    expect(named).toHaveLength(bounded.length - 1);
    expect(new Set(named).size).toBe(named.length);
  });

  it('says "At least" when the server answered that it refused the batch', async () => {
    server.use(http.post(URL, forbidden));
    setup();
    await pick(2);

    await userEvent.click(importButton('2'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Stopped at batch 1 of 1. At least 0 are in. Reviewer role required');
    expect(alert).not.toHaveTextContent('Continue checks it');
  });

  it('does not know what went in when the connection drops', async () => {
    server.use(http.post(URL, () => HttpResponse.error()));
    setup();
    await pick(2);

    await userEvent.click(importButton('2'));

    expect(await screen.findByRole('alert')).toHaveTextContent('0 confirmed so far. The last batch may be in too;');
  });

  it('wraps long lines and caps both lists taller, with their counts above', async () => {
    server.use(
      http.post(URL, () =>
        ok({created: 0, skipped: 0, failed: [{index: 0, title: 'x', reason: 'INSERT_FAILED', fields: []}]}),
      ),
    );
    setup();
    await upload(risFile(`TY  - JOUR\nTI  - A\nTI- ${'y'.repeat(300)}\n${FROM_EMBASE}`));
    await screen.findByText(/references? found/);
    await userEvent.click(importButton('1'));

    expect(await screen.findByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('1 line could not be read')).toBeInTheDocument();
    for (const row of [screen.getByText(/^Line 1: x/), screen.getByText(/^Line 3: TI- y/)]) {
      expect(row.closest('ul')!.parentElement).toHaveClass('max-h-60', 'overflow-y-auto', 'min-w-0', 'break-words');
    }
  });

  it('takes a file dropped anywhere in the dialog and highlights the zone meanwhile', async () => {
    setup();
    const title = screen.getByText('Import articles from RIS file');

    expect(fireEvent.dragOver(title, fileDrag())).toBe(false);
    expect(zone()).toHaveAttribute('data-drag-over', 'true');
    fireEvent.dragLeave(title, {relatedTarget: document.body});
    expect(zone()).not.toHaveAttribute('data-drag-over');

    fireEvent.dragOver(title, fileDrag());
    fireEvent.drop(title, fileDrag());

    expect(await screen.findByText('3 references found. Preview:')).toBeInTheDocument();
    expect(zone()).not.toHaveAttribute('data-drag-over');
  });

  it('a file dropped beside the dialog does not leave the page, only while it is open', () => {
    const {setOpen} = setup();

    expect(fireEvent.dragOver(document.body, fileDrag())).toBe(false);
    expect(fireEvent.drop(document.body, fileDrag())).toBe(false);
    expect(screen.queryByText('refs.ris')).toBeNull();

    setOpen(false);
    expect(fireEvent.drop(document.body, fileDrag())).toBe(true);
  });

  it('refuses a drag while an import runs, without leaving the page', async () => {
    server.use(http.post(URL, () => new Promise<never>(() => {})));
    setup();
    await pick(2);
    await userEvent.click(importButton('2'));
    const dataTransfer = {types: ['Files'], files: [], dropEffect: 'copy'};

    expect(fireEvent.dragOver(screen.getByText('refs.ris'), {dataTransfer})).toBe(false);

    expect(dataTransfer.dropEffect).toBe('none');
    expect(zone()).not.toHaveAttribute('data-drag-over');
  });

  it('shows Go to Screening as an outline button', async () => {
    serveBatches();
    setup();
    await pick(2);
    await userEvent.click(importButton('2'));

    expect(await screen.findByRole('link', {name: 'Go to Screening'})).toHaveClass('border', 'border-input');
  });
});
