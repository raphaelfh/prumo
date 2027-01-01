/** The way out of a stored file that is no PDF: choose the right one, which takes its place. */
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/articlesService', () => ({replaceArticleFile: vi.fn()}));
vi.mock('@/lib/pdfFirstPage', () => ({
  readFirstPage: vi.fn(async (file: File) => ({blocks: [], ...(file.name === 'fake.pdf' && {problem: 'notPdf'})})),
}));

import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {ArticleFileListItem} from '@/services/articleFilesService';
import {replaceArticleFile} from '@/services/articlesService';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';

import {ReplacePdf} from './ReplacePdf';

const BROKEN = {id: 'f1', fileRole: 'MAIN', storageKey: 'p1/a1/x.pdf', originalFilename: 'fake.pdf'} as ArticleFileListItem;
const good = new File(['%PDF-1.7'], 'good.pdf', {type: 'application/pdf'});

function show() {
  const query = createQueryWrapper();
  const invalidate = vi.spyOn(query.queryClient, 'invalidateQueries');
  const onReplaced = vi.fn();
  render(<ReplacePdf projectId="p1" articleId="a1" file={BROKEN} onReplaced={onReplaced} />, {wrapper: query.wrapper});
  return {invalidate, onReplaced, user: userEvent.setup()};
}

beforeEach(() => {
  vi.mocked(replaceArticleFile).mockReset();
});

describe('ReplacePdf', () => {
  it('the chosen PDF takes the place of the file, and what shows it is read again', async () => {
    vi.mocked(replaceArticleFile).mockResolvedValue({ok: true, data: undefined});
    const {invalidate, onReplaced, user} = show();
    await user.upload(screen.getByLabelText('Replace with another PDF'), good);

    await waitFor(() => expect(onReplaced).toHaveBeenCalledTimes(1));
    expect(replaceArticleFile).toHaveBeenCalledWith({projectId: 'p1', articleId: 'a1', old: BROKEN, file: good});
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(articleKeys.files('a1'));
    expect(keys).toContainEqual(articleKeys.byProject('p1'));
    expect(keys).toContainEqual(screeningKeys.project('p1'));
  });

  it('another file that is no PDF is refused before anything is sent', async () => {
    const {user} = show();
    await user.upload(screen.getByLabelText('Replace with another PDF'), new File(['x'], 'fake.pdf', {type: 'application/pdf'}));
    expect(await screen.findByText('fake.pdf: This file cannot be opened as a PDF.')).toBeInTheDocument();
    expect(replaceArticleFile).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: 'Replace with another PDF'})).toBeEnabled();
  });

  it('a failure is said, and it can be pressed again', async () => {
    vi.mocked(replaceArticleFile).mockResolvedValue({ok: false, error: new Error('Upload failed: offline')});
    const {onReplaced, user} = show();
    await user.upload(screen.getByLabelText('Replace with another PDF'), good);
    expect(await screen.findByText('Upload failed: offline')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Replace with another PDF'})).toBeEnabled();
    expect(onReplaced).not.toHaveBeenCalled();
  });
});
