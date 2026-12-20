/**
 * The batch PDF attach dialog: files paired with full-text reports by hand,
 * flags for a target that has a main PDF or that another file names, three
 * uploads at a time, a result per file and a retry of the failed ones only.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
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

import {row} from './screeningWorkspace.fixtures';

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
  it('pairs picked files by hand, uploads three at a time and retries only the failed one', async () => {
    let active = 0;
    let peak = 0;
    const failOnce = new Set(['d.pdf']);
    vi.mocked(uploadArticleFile).mockImplementation(async ({file}) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (failOnce.delete(file.name)) return {ok: false, error: new Error('Upload failed')};
      return {ok: true, data: undefined};
    });
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta', 'Gamma', 'Delta', 'Has PDF Epsilon'));
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf', 'f.pdf');

    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for b.pdf', 'Beta');
    await pick(user, 'Report for c.pdf', 'Gamma');
    await pick(user, 'Report for d.pdf', 'Delta');
    await pick(user, 'Report for e.pdf', 'Has PDF Epsilon');
    await pick(user, 'Report for f.pdf', 'Alpha');

    expect(screen.getAllByText('Already has a main PDF')).toHaveLength(1);
    expect(screen.getAllByText('Another file is attached to this report')).toHaveLength(2);
    await user.click(screen.getByRole('button', {name: 'Attach 4 PDFs'}));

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
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));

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
    expect(await screen.findByText('1 files skipped (not PDFs or too large)')).toBeInTheDocument();
    expect(screen.queryByText('Pick at most 100 PDFs')).toBeNull();
    expect(screen.getByRole('combobox', {name: 'Report for ok.pdf'})).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: 'Report for notes.txt'})).toBeNull();
  });

  it('disables the trigger and the close button while uploading', async () => {
    let finish: () => void = () => {};
    vi.mocked(uploadArticleFile).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ok: true, data: undefined});
        }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await pickFiles(user, 'a.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await user.click(screen.getByRole('button', {name: 'Attach 1 PDF'}));

    const busy = screen.getByRole('button', {name: 'Attach 1 PDF'});
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', {name: 'Done'})).toBeDisabled();
    expect(screen.queryByRole('button', {name: 'Close'})).toBeNull();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    finish();
    expect(await screen.findByText('Attached')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Done'})).toBeEnabled());
  });

  it('invalidates files, the screening family and the article lists after the run', async () => {
    vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: undefined});
    const user = userEvent.setup();
    const {invalidate} = renderButton(rowsFor('Alpha', 'Beta'));
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf');
    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for b.pdf', 'Beta');
    await user.click(screen.getByRole('button', {name: 'Attach 2 PDFs'}));

    await waitFor(() => expect(screen.getAllByText('Attached')).toHaveLength(2));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(screeningKeys.project('p1'));
    expect(keys).toContainEqual(articleKeys.byProject('p1'));
    expect(keys).toContainEqual(articleKeys.library('p1'));
    expect(keys).toContainEqual(articleKeys.files('art1'));
    expect(keys).toContainEqual(articleKeys.files('art2'));
  });
  it('shows a loading state while matching and disables confirmation', async () => {
    server.use(
      http.post(MATCH_URL, async () => {
        await delay(150);
        return HttpResponse.json({
          ok: true,
          data: {results: [{index: 0, filename: 'a.pdf', ...{status: 'matched', candidates: [candidate('art1', 'Alpha')]}}]},
        });
      }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf')]);

    expect(await screen.findByText('Matching 1 files…')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', {name: /^Attach/, hidden: false})).toBeDisabled();

    expect(await screen.findByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.queryByText('Matching 1 files…')).toBeNull();
    expect(screen.getByRole('button', {name: 'Attach 1 PDF'})).toBeEnabled();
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
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf');

    expect(bodies).toEqual([
      {files: [{filename: 'a.pdf', doi: '10.1/a'}, {filename: 'b.pdf', pmid: '222'}, {filename: 'c.pdf'}]},
    ]);
    expect(screen.getByRole('combobox', {name: 'Report for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.getByText('Pick one of 2 matching reports')).toBeInTheDocument();
    expect(screen.getByText('No report matched')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Attach 1 PDF'})).toBeEnabled();

    await user.click(screen.getByRole('combobox', {name: 'Report for b.pdf'}));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a report', 'Beta', 'Gamma']);
  });
});
