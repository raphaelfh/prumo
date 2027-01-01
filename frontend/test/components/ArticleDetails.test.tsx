/** The details of an article, to read: what it has, without one control that would change it. */
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({fetchArticle: vi.fn(), downloadFileBlob: vi.fn(), listArticleFiles: vi.fn(), triggerDownload: vi.fn()}));
vi.mock('@/services/articlesService', () => ({fetchArticle: m.fetchArticle, downloadFileBlob: m.downloadFileBlob}));
vi.mock('@/services/articleFilesService', () => ({listArticleFiles: m.listArticleFiles}));
vi.mock('@/lib/download', () => ({triggerDownload: m.triggerDownload}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));

import {ArticleDetails} from '@/components/articles/ArticleDetails';
import {t} from '@/lib/copy';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';

const ARTICLE = {
  title: 'Nurse-led clinics', article_type: 'JOUR', authors: ['Doe, Jane', 'Roe, Sam'], abstract: null,
  journal_title: 'The Journal', publication_year: 2024, publication_month: null, doi: '10.1/x', pmid: null,
  keywords: [], mesh_terms: null, url_landing: 'https://example.org/a', url_pdf: 'javascript:alert(1)', open_access: false,
};
const NAME = 'a-very-long-file-name-of-a-trial-with-its-year-2024-and-its-authors.pdf';

const view = () => render(<ArticleDetails articleId="a1" />, {wrapper: createQueryWrapper().wrapper});
const valueOf = (label: string) => screen.getByText(label, {selector: 'dt'}).nextElementSibling;

beforeEach(() => {
  vi.clearAllMocks();
  m.fetchArticle.mockResolvedValue({ok: true, data: ARTICLE});
  m.listArticleFiles.mockResolvedValue([{id: 'f1', fileRole: 'MAIN', originalFilename: NAME, storageKey: 'k1', bytes: 1048576}]);
  m.downloadFileBlob.mockResolvedValue({ok: true, data: new Blob(['x'])});
});

describe('ArticleDetails', () => {
  it('reads what the article has and leaves out what it has not', async () => {
    view();
    expect(await screen.findByRole('heading', {name: 'Nurse-led clinics'})).toBeInTheDocument();
    expect(valueOf('Item type')).toHaveTextContent('Journal article');
    expect(valueOf('Authors')).toHaveTextContent('Doe, Jane; Roe, Sam');
    expect(valueOf('Publication year')).toHaveTextContent('2024');
    for (const label of ['Publication month', 'PMID', 'Keywords', 'Open access', 'Abstract']) {
      expect(screen.queryByText(label, {selector: 'dt'})).toBeNull();
    }
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('links an identifier and a web address, and nothing else', async () => {
    view();
    expect(await screen.findByRole('link', {name: '10.1/x'})).toHaveAttribute('href', 'https://doi.org/10.1/x');
    expect(screen.getByRole('link', {name: 'https://example.org/a'})).toBeInTheDocument();
    expect(valueOf('PDF URL')).toHaveTextContent('javascript:alert(1)');
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('names each file whole, to open or to download', async () => {
    view();
    const file = await screen.findByRole('listitem');
    expect(within(file).getByText(NAME)).not.toHaveClass('truncate');
    expect(within(file).getAllByRole('button').map((b) => b.textContent)).toEqual(['View', 'Download']);
    await userEvent.click(within(file).getByRole('button', {name: 'Download'}));
    expect(m.triggerDownload).toHaveBeenCalledWith(expect.any(Blob), NAME);
  });

  it('says that the article could not be read, and reads it again', async () => {
    m.fetchArticle.mockResolvedValueOnce({ok: false, error: new Error('down')});
    view();
    expect(await screen.findByText(t('articles', 'detailsError'))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    expect(await screen.findByRole('heading', {name: 'Nurse-led clinics'})).toBeInTheDocument();
  });
});
