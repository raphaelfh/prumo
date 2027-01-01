/**
 * The batch PDF attach dialog: files paired with full-text reports by hand,
 * flags for a target that has a main PDF or that another file names, three
 * uploads at a time, a result per file and a retry of the failed ones only.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(),
}));
const IDS: Record<string, {doi?: string; pmid?: string}> = {};
vi.mock('@/lib/pdfIdentifiers', () => ({
  readPdfIdentifiers: vi.fn(async (file: File) => IDS[file.name] ?? {}),
}));

import {BatchPdfAttachButton} from '@/components/screening/BatchPdfAttachDialog';
import {articleKeys} from '@/lib/query-keys';
import {readPdfIdentifiers} from '@/lib/pdfIdentifiers';
import {screeningKeys} from '@/lib/query-keys/screening';
import {uploadArticleFile} from '@/services/articlesService';
import type {FileMatchResult, MatchFilesRequest} from '@/services/articleFileMatchService';
import type {ScreeningRecordRow} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

import {row} from './screening.fixtures';

function rowsFor(...titles: string[]): ScreeningRecordRow[] {
  return titles.map((title, i) =>
    row({
      phase: 'full_text',
      article_id: `art${i + 1}`,
      assignment_id: `a${i + 1}`,
      title,
      has_pdf: title.startsWith('Has PDF'),
    }),
  );
}

const pdf = (name: string) => new File(['%PDF'], name, {type: 'application/pdf'});

const MATCH_URL = '*/api/v1/projects/:projectId/articles/match-files';
const candidate = (articleId: string, title: string, hasMain = false) => ({
  article_id: articleId,
  title,
  has_main: hasMain,
});

/** Serves match-files: `answer` maps each requested file to its result; the request bodies are recorded. */
function serveMatches(answer: (filename: string, index: number) => Omit<FileMatchResult, 'index' | 'filename'>) {
  const bodies: MatchFilesRequest[] = [];
  server.use(
    http.post(MATCH_URL, async ({request}) => {
      const body = (await request.json()) as MatchFilesRequest;
      bodies.push(body);
      const results = body.files.map((file, index) => ({index, filename: file.filename, ...answer(file.filename, index)}));
      return HttpResponse.json({ok: true, data: {results}});
    }),
  );
  return bodies;
}

const unmatched = () => ({status: 'unmatched' as const, candidates: []});

/** Picks the files, then waits for the matching phase to end: the table is the sign. */
async function pickFiles(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
  await user.upload(screen.getByLabelText('Select PDFs'), names.map(pdf));
  await screen.findByRole('combobox', {name: `Report for ${names[0]}`});
}

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: string, option: string) {
  await user.click(screen.getByRole('combobox', {name: trigger}));
  await user.click(await screen.findByRole('option', {name: option}));
}

function renderButton(rows: ScreeningRecordRow[]) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <BatchPdfAttachButton projectId="p1" rows={rows} />
    </QueryClientProvider>,
  );
  return {invalidate};
}

beforeEach(() => {
  for (const key of Object.keys(IDS)) delete IDS[key];
  vi.mocked(readPdfIdentifiers).mockClear();
  serveMatches(unmatched);
  vi.mocked(uploadArticleFile).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.releasePointerCapture = vi.fn();
});

describe('BatchPdfAttachDialog', () => {
  it('files paired by hand: one says its report has a main PDF, two say they name the same report', async () => {
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Has PDF Epsilon'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'e.pdf', 'f.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for e.pdf', 'Has PDF Epsilon');
    await pick(user, 'Report for f.pdf', 'Alpha');

    expect(screen.getAllByText('Already has a main PDF; this file will be added as a supplementary file')).toHaveLength(1);
    expect(screen.getAllByText('Another file is added to this report')).toHaveLength(2);
    // Ticked by itself: only the first file of a report that has none.
    expect(screen.getByRole('button', {name: 'Add 1 PDF'})).toBeEnabled();
  });

  it('uploads three at a time and retries only the failed one', async () => {
    let active = 0;
    let peak = 0;
    const failOnce = new Set(['d.pdf']);
    vi.mocked(uploadArticleFile).mockImplementation(async ({file}) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (failOnce.delete(file.name)) return {ok: false, error: new Error('Upload failed')};
      return {ok: true, data: {parseQueued: true}};
    });
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta', 'Gamma', 'Delta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf', 'd.pdf');

    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for b.pdf', 'Beta');
    await pick(user, 'Report for c.pdf', 'Gamma');
    await pick(user, 'Report for d.pdf', 'Delta');
    await user.click(screen.getByRole('button', {name: 'Add 4 PDFs'}));

    expect(await screen.findByRole('button', {name: 'Retry failed (1)'})).toBeInTheDocument();
    expect(uploadArticleFile).toHaveBeenCalledTimes(4);
    expect(peak).toBeLessThanOrEqual(3);
    expect(vi.mocked(uploadArticleFile).mock.calls.every(([params]) => params.role === 'MAIN')).toBe(true);

    await user.click(screen.getByRole('button', {name: 'Retry failed (1)'}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(5));
    expect(vi.mocked(uploadArticleFile).mock.calls[4][0].file.name).toBe('d.pdf');
    await waitFor(() => expect(screen.queryByRole('button', {name: /Retry failed/})).toBeNull());
  });

  it('refuses more than 100 files and skips non-PDF files with a message', async () => {
    const user = userEvent.setup({applyAccept: false});
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));

    await user.upload(
      screen.getByLabelText('Select PDFs'),
      Array.from({length: 101}, (_, i) => pdf(`f${i}.pdf`)),
    );
    expect(await screen.findByText('Pick at most 100 PDFs')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();

    await user.upload(screen.getByLabelText('Select PDFs'), [
      pdf('ok.pdf'),
      new File(['x'], 'notes.txt', {type: 'text/plain'}),
    ]);
    expect(await screen.findByText('1 file skipped (not a PDF or too large)')).toBeInTheDocument();
    expect(screen.queryByText('Pick at most 100 PDFs')).toBeNull();
    expect(await screen.findByRole('combobox', {name: 'Report for ok.pdf'})).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: 'Report for notes.txt'})).toBeNull();

    await user.upload(screen.getByLabelText('Select PDFs'), [
      pdf('ok.pdf'),
      new File(['x'], 'a.txt', {type: 'text/plain'}),
      new File(['x'], 'b.txt', {type: 'text/plain'}),
    ]);
    expect(await screen.findByText('2 files skipped (not PDFs or too large)')).toBeInTheDocument();
  });

  it('keeps the dialog usable when an upload throws: the row fails and the buttons unlock', async () => {
    vi.mocked(uploadArticleFile).mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await user.click(screen.getByRole('button', {name: 'Add 1 PDF'}));

    expect(await screen.findByText('network down')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Done'})).toBeEnabled());
    expect(screen.getByRole('button', {name: 'Retry failed (1)'})).toBeEnabled();
  });

  it('unlocks the dialog and shows a batch error when the refresh after the run throws', async () => {
    vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}});
    const user = userEvent.setup();
    const {invalidate} = renderButton(rowsFor('Alpha'));
    invalidate.mockRejectedValue(new Error('refresh failed'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await user.click(screen.getByRole('button', {name: 'Add 1 PDF'}));

    expect(await screen.findByText('Could not finish the upload: refresh failed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Done'})).toBeEnabled());
  });

  it('disables the trigger and the close button while uploading', async () => {
    let finish: () => void = () => {};
    vi.mocked(uploadArticleFile).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ok: true, data: {parseQueued: true}});
        }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await user.click(screen.getByRole('button', {name: 'Add 1 PDF'}));

    const busy = screen.getByRole('button', {name: 'Add 1 PDF'});
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', {name: 'Done'})).toBeDisabled();
    expect(screen.queryByRole('button', {name: 'Close'})).toBeNull();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    finish();
    expect(await screen.findByText('Added')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Done'})).toBeEnabled());
  });

  it('invalidates files, the screening family and the article lists after the run', async () => {
    vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}});
    const user = userEvent.setup();
    const {invalidate} = renderButton(rowsFor('Alpha', 'Beta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for b.pdf', 'Beta');
    await user.click(screen.getByRole('button', {name: 'Add 2 PDFs'}));

    await waitFor(() => expect(screen.getAllByText('Added')).toHaveLength(2));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(screeningKeys.project('p1'));
    expect(keys).toContainEqual(articleKeys.byProject('p1'));
    expect(keys).toContainEqual(articleKeys.library('p1'));
    expect(keys).toContainEqual(articleKeys.files('art1'));
    expect(keys).toContainEqual(articleKeys.files('art2'));
  });
  it('shows a loading state while matching and disables confirmation', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(MATCH_URL, async () => {
        await hold;
        return HttpResponse.json({
          ok: true,
          data: {results: [{index: 0, filename: 'a.pdf', ...{status: 'matched', candidates: [candidate('art1', 'Alpha')]}}]},
        });
      }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf')]);

    expect(await screen.findByText('Matching 1 files…')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', {name: /^Add \d|^Add PDFs/, hidden: false})).toBeDisabled();
    release();

    expect(await screen.findByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.queryByText('Matching 1 files…')).toBeNull();
    expect(screen.getByRole('button', {name: 'Add 1 PDF'})).toBeEnabled();
  });

  it('proposes reports, sends only identifiers, and offers ties only their own candidates', async () => {
    IDS['a.pdf'] = {doi: '10.1/a'};
    IDS['b.pdf'] = {pmid: '222'};
    const bodies = serveMatches((filename) => {
      if (filename === 'a.pdf') return {status: 'matched', candidates: [candidate('art1', 'Alpha')]};
      if (filename === 'b.pdf') return {status: 'ambiguous', candidates: [candidate('art2', 'Beta'), candidate('art3', 'Gamma')]};
      return unmatched();
    });
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta', 'Gamma', 'Delta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf');

    expect(bodies).toEqual([
      {files: [{filename: 'a.pdf', doi: '10.1/a'}, {filename: 'b.pdf', pmid: '222'}, {filename: 'c.pdf'}]},
    ]);
    expect(screen.getByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.getByText('Pick one of 2 matching reports')).toBeInTheDocument();
    expect(screen.getByText('No report matched')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Add 1 PDF'})).toBeEnabled();

    await user.click(screen.getByRole('combobox', {name: 'Report for b.pdf'}));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a report', 'Beta', 'Gamma']);
  });

  it('a failed match request shows the error with Retry and Pick by hand', async () => {
    let calls = 0;
    server.use(
      http.post(MATCH_URL, async ({request}) => {
        calls += 1;
        const body = (await request.json()) as MatchFilesRequest;
        if (calls === 1) {
          return HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'Matching is down'}}, {status: 500});
        }
        const results = body.files.map((file, index) => ({
          index,
          filename: file.filename,
          status: 'matched',
          candidates: [candidate('art1', 'Alpha')],
        }));
        return HttpResponse.json({ok: true, data: {results}});
      }),
    );
    IDS['a.pdf'] = {doi: '10.1234/a'};
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf')]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not match the files');
    expect(alert).toHaveTextContent('prumo could not answer. Try again in a moment.');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', {name: /^Add \d|^Add PDFs/})).toBeDisabled();

    await user.click(screen.getByRole('button', {name: 'Retry'}));
    expect(await screen.findByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(calls).toBe(2);
    // the identifiers were kept: the retry re-posts, it does not re-read the file
    expect(readPdfIdentifiers).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', {name: 'Add 1 PDF'})).toBeEnabled();
  });

  it('Pick by hand after a failed match shows the table with no proposals', async () => {
    server.use(
      http.post(MATCH_URL, () =>
        HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'Matching is down'}}, {status: 500}),
      ),
    );
    vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}});
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf'), pdf('b.pdf')]);
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', {name: 'Pick by hand'}));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Choose a report');
    expect(screen.getByRole('combobox', {name: 'Report for b.pdf'})).toHaveTextContent('Choose a report');
    expect(screen.queryByText('No report matched')).toBeNull();
    expect(screen.getByRole('button', {name: /^Add \d|^Add PDFs/})).toBeDisabled();

    await pick(user, 'Report for a.pdf', 'Beta');
    await user.click(screen.getByRole('button', {name: 'Add 1 PDF'}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(1));
    expect(vi.mocked(uploadArticleFile).mock.calls[0][0]).toMatchObject({articleId: 'art2', role: 'MAIN'});
  });

  it('reads the identifiers of each file once and sends no more than the files picked', async () => {
    const bodies = serveMatches(unmatched);
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf');

    expect(readPdfIdentifiers).toHaveBeenCalledTimes(3);
    expect(vi.mocked(readPdfIdentifiers).mock.calls.map(([file]) => file.name)).toEqual(['a.pdf', 'b.pdf', 'c.pdf']);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].files).toHaveLength(3);
  });

  it('proposes reports for ten files, flags the awkward ones and uploads only what the user confirms', async () => {
    // f1 f2 f4 f8 f9 f10 match distinct reports; f3 matches a report that already has a MAIN;
    // f5 names the same report as f4; f6 is a tie; f7 ("scan001.pdf") has no match.
    const titles = ['Alpha', 'Beta', 'Has PDF Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu'];
    const names = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'scan001', 'f8', 'f9', 'f10'].map((n) => `${n}.pdf`);
    IDS['f1.pdf'] = {doi: '10.1234/alpha'};
    IDS['f2.pdf'] = {pmid: '2222'};
    IDS['f3.pdf'] = {doi: '10.1234/gamma', pmid: '3333'};
    const proposals: Record<string, ReturnType<typeof candidate>[]> = {
      'f1.pdf': [candidate('art1', 'Alpha')],
      'f2.pdf': [candidate('art2', 'Beta')],
      'f3.pdf': [candidate('art3', 'Has PDF Gamma', true)],
      'f4.pdf': [candidate('art4', 'Delta')],
      'f5.pdf': [candidate('art4', 'Delta')],
      'f6.pdf': [candidate('art11', 'Lambda'), candidate('art12', 'Mu')],
      'f8.pdf': [candidate('art8', 'Theta')],
      'f9.pdf': [candidate('art9', 'Iota')],
      'f10.pdf': [candidate('art10', 'Kappa')],
    };
    const bodies = serveMatches((filename) => {
      const found = proposals[filename] ?? [];
      if (found.length === 0) return unmatched();
      return {status: found.length === 1 ? 'matched' : 'ambiguous', candidates: found};
    });

    let active = 0;
    let peak = 0;
    const failOnce = new Set(['f8.pdf']);
    vi.mocked(uploadArticleFile).mockImplementation(async ({file}) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (failOnce.delete(file.name)) return {ok: false, error: new Error('Upload failed')};
      return {ok: true, data: {parseQueued: true}};
    });

    const user = userEvent.setup();
    renderButton(rowsFor(...titles));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, ...names);

    // the request carries the filename and the identifiers read, in order, and nothing else
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toEqual({
      files: [
        {filename: 'f1.pdf', doi: '10.1234/alpha'},
        {filename: 'f2.pdf', pmid: '2222'},
        {filename: 'f3.pdf', doi: '10.1234/gamma', pmid: '3333'},
        {filename: 'f4.pdf'},
        {filename: 'f5.pdf'},
        {filename: 'f6.pdf'},
        {filename: 'scan001.pdf'},
        {filename: 'f8.pdf'},
        {filename: 'f9.pdf'},
        {filename: 'f10.pdf'},
      ],
    });

    // proposals and flags, before anything is uploaded
    expect(screen.getByRole('combobox', {name: 'Report for f1.pdf'})).toHaveTextContent('Alpha');
    expect(screen.getByRole('combobox', {name: 'Report for f4.pdf'})).toHaveTextContent('Delta');
    expect(screen.getAllByText('Already has a main PDF; this file will be added as a supplementary file')).toHaveLength(1);
    expect(screen.getAllByText('Another file is added to this report')).toHaveLength(2);
    expect(screen.getAllByText('Pick one of 2 matching reports')).toHaveLength(1);
    expect(screen.getAllByText('No report matched')).toHaveLength(1);
    expect(screen.getByRole('checkbox', {name: 'Add f3.pdf'})).not.toBeChecked();
    expect(screen.getByRole('checkbox', {name: 'Add f5.pdf'})).not.toBeChecked();
    expect(screen.getByRole('checkbox', {name: 'Add f4.pdf'})).toBeChecked();
    expect(screen.getByRole('button', {name: 'Add 6 PDFs'})).toBeEnabled();

    // ties and misses are picked by hand
    await pick(user, 'Report for f6.pdf', 'Lambda');
    await pick(user, 'Report for scan001.pdf', 'Mu');
    await user.click(screen.getByRole('button', {name: 'Add 8 PDFs'}));

    expect(await screen.findByRole('button', {name: 'Retry failed (1)'})).toBeInTheDocument();
    expect(uploadArticleFile).toHaveBeenCalledTimes(8);
    expect(peak).toBeLessThanOrEqual(3);
    const uploaded = vi.mocked(uploadArticleFile).mock.calls.map(([params]) => params.file.name).sort();
    expect(uploaded).toEqual(['f1.pdf', 'f10.pdf', 'f2.pdf', 'f4.pdf', 'f6.pdf', 'f8.pdf', 'f9.pdf', 'scan001.pdf']);
    expect(vi.mocked(uploadArticleFile).mock.calls.every(([params]) => params.role === 'MAIN')).toBe(true);

    await user.click(screen.getByRole('button', {name: 'Retry failed (1)'}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(9));
    expect(vi.mocked(uploadArticleFile).mock.calls[8][0].file.name).toBe('f8.pdf');
    await waitFor(() => expect(screen.queryByRole('button', {name: /Retry failed/})).toBeNull());
    expect(screen.getAllByText('Added')).toHaveLength(8);
  });
});
