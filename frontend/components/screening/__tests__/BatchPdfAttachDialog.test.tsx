/**
 * The batch PDF attach dialog: a report proposed for each file with what it was matched by, the others chosen from a
 * list to search, flags for a target that has a main PDF or that another file names, three uploads at a time, a
 * result per file and a retry of the failed ones only. What makes a match: `reportMatch.test.ts`.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(),
}));
/** What the files say of themselves, by name. */
const PAGES: Record<string, Partial<FirstPage>> = {};
vi.mock('@/lib/pdfFirstPage', () => ({
  readFirstPage: vi.fn(async (file: File) => ({blocks: [], ...PAGES[file.name]})),
}));

import {BatchPdfAttachButton} from '@/components/screening/BatchPdfAttachDialog';
import {articleKeys} from '@/lib/query-keys';
import {readFirstPage, type FirstPage} from '@/lib/pdfFirstPage';
import {screeningKeys} from '@/lib/query-keys/screening';
import {uploadArticleFile} from '@/services/articlesService';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {row} from './screening.fixtures';

function rowsFor(...titles: string[]): ScreeningRecordRow[] {
  return titles.map((title, i) =>
    row({
      phase: 'full_text',
      article_id: `art${i + 1}`,
      assignment_id: `a${i + 1}`,
      title,
      first_author: `Author${i + 1}, A`,
      publication_year: 2000 + i,
      doi: `10.1234/report.${1000 + i}`,
      has_pdf: title.startsWith('Has PDF'),
    }),
  );
}

const pdf = (name: string) => new File(['%PDF'], name, {type: 'application/pdf'});

/** Picks the files, then waits until they are read: the list is the sign. */
async function pickFiles(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
  await user.upload(screen.getByLabelText('Select PDFs'), names.map(pdf));
  await screen.findByRole('combobox', {name: `Article for ${names[0]}`});
}

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: string, option: string) {
  await user.click(screen.getByRole('combobox', {name: trigger}));
  await user.click(await screen.findByRole('option', {name: new RegExp(`^${option}`)}));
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
  for (const key of Object.keys(PAGES)) delete PAGES[key];
  vi.mocked(readFirstPage).mockClear();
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
    await pick(user, 'Article for a.pdf', 'Alpha');
    await pick(user, 'Article for e.pdf', 'Has PDF Epsilon');
    await pick(user, 'Article for f.pdf', 'Alpha');

    expect(screen.getAllByText('Already has a main PDF; this file will be added as a supplementary file')).toHaveLength(1);
    expect(screen.getAllByText('Another file is added to this article')).toHaveLength(2);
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

    await pick(user, 'Article for a.pdf', 'Alpha');
    await pick(user, 'Article for b.pdf', 'Beta');
    await pick(user, 'Article for c.pdf', 'Gamma');
    await pick(user, 'Article for d.pdf', 'Delta');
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

  it('refuses more than 100 files, and names each one that is no PDF', async () => {
    const user = userEvent.setup({applyAccept: false});
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));

    await user.upload(
      screen.getByLabelText('Select PDFs'),
      Array.from({length: 101}, (_, i) => pdf(`f${i}.pdf`)),
    );
    expect(await screen.findByText('Pick at most 100 PDFs')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();

    await user.upload(screen.getByLabelText('Select PDFs'), [
      pdf('ok.pdf'),
      new File(['x'], 'notes.txt', {type: 'text/plain'}),
    ]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not added:notes.txt: This file cannot be opened as a PDF.');
    expect(screen.queryByText('Pick at most 100 PDFs')).toBeNull();
    expect(await screen.findByRole('combobox', {name: 'Article for ok.pdf'})).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: 'Article for notes.txt'})).toBeNull();

    await user.upload(screen.getByLabelText('Select PDFs'), [
      pdf('ok.pdf'),
      new File(['x'], 'a.txt', {type: 'text/plain'}),
      new File(['x'], 'b.txt', {type: 'text/plain'}),
    ]);
    await waitFor(() => expect(within(screen.getByRole('alert')).getAllByRole('listitem')).toHaveLength(2));
  });

  it('a file that only has the name of a PDF is not offered: it says why', async () => {
    PAGES['fake.pdf'] = {problem: 'notPdf'};
    PAGES['locked.pdf'] = {problem: 'locked'};
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), ['fake.pdf', 'good.pdf', 'locked.pdf'].map(pdf));

    expect(await screen.findByRole('combobox', {name: 'Article for good.pdf'})).toBeInTheDocument();
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(within(screen.getByRole('alert')).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'fake.pdf: This file cannot be opened as a PDF.',
      'locked.pdf: This PDF is locked with a password. Save a copy without the password and add that one.',
    ]);
    // It counts only what can be added.
    expect(screen.getByRole('status')).toHaveTextContent('No article was found. Choose each by hand.');

    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('fake.pdf')]);
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('fake.pdf');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('keeps the dialog usable when an upload throws: the row fails and the buttons unlock', async () => {
    vi.mocked(uploadArticleFile).mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf');
    await pick(user, 'Article for a.pdf', 'Alpha');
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
    await pick(user, 'Article for a.pdf', 'Alpha');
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
    await pick(user, 'Article for a.pdf', 'Alpha');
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
    await pick(user, 'Article for a.pdf', 'Alpha');
    await pick(user, 'Article for b.pdf', 'Beta');
    await user.click(screen.getByRole('button', {name: 'Add 2 PDFs'}));

    await waitFor(() => expect(screen.getAllByText('Added')).toHaveLength(2));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(screeningKeys.project('p1'));
    expect(keys).toContainEqual(articleKeys.byProject('p1'));
    expect(keys).toContainEqual(articleKeys.library('p1'));
    expect(keys).toContainEqual(articleKeys.files('art1'));
    expect(keys).toContainEqual(articleKeys.files('art2'));
  });

  it('says which file is being read; nothing can be added until all are', async () => {
    let release = () => {};
    vi.mocked(readFirstPage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({doi: '10.1234/report.1000', blocks: []});
        }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf'), pdf('b.pdf')]);

    expect(await screen.findByText('Reading PDF 1 of 2…')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('button', {name: 'Add 0 PDFs'})).toBeDisabled();
    release();

    expect(await screen.findByRole('combobox', {name: 'Article for a.pdf'})).toHaveTextContent('AlphaAuthor1 2000');
    expect(screen.getByRole('status')).toHaveTextContent('An article was found for 1 of 2 PDFs. Choose the others by hand.');
    expect(screen.getByRole('button', {name: 'Add 1 PDF'})).toBeEnabled();
  });

  it('a dialog closed while it reads starts anew', async () => {
    let release = () => {};
    vi.mocked(readFirstPage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({blocks: []});
        }),
    );
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), [pdf('a.pdf')]);
    await screen.findByText('Reading PDF 1 of 1…');
    await user.keyboard('{Escape}');
    release();
    await user.click(await screen.findByRole('button', {name: 'Add PDFs'}));
    expect(screen.getByRole('button', {name: 'Select PDFs'})).toBeEnabled();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('says what each was matched by, and offers what may fit first', async () => {
    PAGES['a.pdf'] = {doi: '10.1234/report.1000'};
    PAGES['b.pdf'] = {doi: '10.1234/report.1001', pmid: '222'};
    const user = userEvent.setup();
    const rows = rowsFor('Alpha', 'Beta', 'Has PDF Gamma', 'Delta');
    rows[3].pmid = '222';
    renderButton(rows);
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf', 'report.1002.pdf');

    expect(screen.getByRole('combobox', {name: 'Article for a.pdf'})).toHaveTextContent('Alpha');
    expect(screen.getByText('Matched by the DOI stored in the PDF')).toBeInTheDocument();
    expect(screen.getByText('Matched by the DOI in the file name')).toBeInTheDocument();
    expect(screen.getByText('2 articles may fit. Choose one.')).toBeInTheDocument();
    expect(screen.getByText('No article found. Choose one.')).toBeInTheDocument();
    // What waits for a choice comes first.
    expect(screen.getAllByRole('combobox').map((field) => field.getAttribute('aria-label'))).toEqual(
      ['b.pdf', 'c.pdf', 'a.pdf', 'report.1002.pdf'].map((name) => `Article for ${name}`),
    );

    await user.click(screen.getByRole('combobox', {name: 'Article for b.pdf'}));
    const groups = screen.getAllByRole('group').map((group) => [
      group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent,
      ...within(group).getAllByRole('option').map((option) => option.textContent),
    ]);
    expect(groups).toEqual([
      ['May fit this file', 'Beta Author2 2001', 'Delta Author4 2003'],
      ['Articles without a PDF', 'Alpha Author1 2000'],
      ['Articles with a PDF', 'Has PDF Gamma Author3 2002'],
    ]);
  });

  it('the list is searched by author, year and title; a report chosen by hand can be taken back', async () => {
    PAGES['a.pdf'] = {doi: '10.1234/report.1000'};
    const user = userEvent.setup();
    const rows = rowsFor('Alpha', 'Beta', 'Gamma');
    rows[2].first_author = 'Hernández, José';
    renderButton(rows);
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf');
    const field = screen.getByRole('combobox', {name: 'Article for a.pdf'});

    await user.click(field);
    await user.type(screen.getByPlaceholderText('Author, year or title'), '2002 hernandez');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(field).toHaveTextContent('GammaHernández 2002');
    // It was not matched by anything now.
    expect(screen.queryByText(/^Matched by/)).toBeNull();

    await user.click(field);
    await user.type(screen.getByPlaceholderText('Author, year or title'), 'nobody');
    expect(screen.getByText('No article found')).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText('Author, year or title'));
    await user.click(screen.getByRole('option', {name: 'No article'}));
    expect(field).toHaveTextContent('Choose an article');
    expect(screen.getByRole('button', {name: 'Add 0 PDFs'})).toBeDisabled();
  });

  it('a matched report that has a PDF, or that another file took, waits for a tick', async () => {
    for (const name of ['a.pdf', 'b.pdf']) PAGES[name] = {doi: '10.1234/report.1000'};
    PAGES['c.pdf'] = {doi: '10.1234/report.1001'};
    vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}});
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Has PDF Beta'));
    await user.click(screen.getByRole('button', {name: 'Add PDFs'}));
    await pickFiles(user, 'a.pdf', 'b.pdf', 'c.pdf');

    expect(screen.getByRole('status')).toHaveTextContent('An article was found for every PDF.');
    expect(screen.getByRole('checkbox', {name: 'Add a.pdf'})).toBeChecked();
    expect(screen.getByRole('checkbox', {name: 'Add b.pdf'})).not.toBeChecked();
    expect(screen.getByRole('checkbox', {name: 'Add c.pdf'})).not.toBeChecked();
    await user.click(screen.getByRole('button', {name: 'Add 1 PDF'}));
    await screen.findByText('Added');
    expect(vi.mocked(uploadArticleFile).mock.calls.map(([{file, articleId, role}]) => [file.name, articleId, role])).toEqual([
      ['a.pdf', 'art1', 'MAIN'],
    ]);
  });
});
