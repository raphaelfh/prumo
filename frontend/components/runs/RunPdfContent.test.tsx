import {render} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {RunPdfContent} from './RunPdfContent';

const pdfViewerSpy = vi.fn();

beforeEach(() => {
  mockSelectedFile.mockReturnValue(null);
  mockRole.mockReturnValue('reviewer');
});

vi.mock('@prumo/pdf-viewer', () => ({
  PrumoPdfViewer: (props: unknown) => {
    pdfViewerSpy(props);
    return <div data-testid="pdf-viewer-stub" />;
  },
}));

const mockSelectedFile = vi.fn();
vi.mock('@/hooks/extraction/useArticleDocuments', () => ({
  useArticleDocuments: () => ({
    files: [],
    selectedFileId: null,
    setSelectedFileId: vi.fn(),
    selectedFile: mockSelectedFile(),
    source: null,
    readerBlocks: [],
    readerLoading: false,
  }),
}));

const mockRole = vi.fn();
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: mockRole()}),
}));

const mockArticleDetail = vi.fn();
vi.mock('@/hooks/extraction/useArticleDetail', () => ({
  useArticleDetail: () => mockArticleDetail(),
}));

/** The re-parse control's mutation hook runs on every render, file or not. */
function renderPanel(articleId: string) {
  const client = new QueryClient({defaultOptions: {mutations: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <RunPdfContent articleId={articleId} projectId="project-1" />
    </QueryClientProvider>,
  );
}

describe('RunPdfContent — article DOI reaches the viewer as externalLink', () => {
  it('passes an externalLink pointing at doi.org when the article has a DOI', () => {
    mockArticleDetail.mockReturnValue({data: {doi: '10.1234/abcd'}});
    renderPanel('article-1');

    const props = pdfViewerSpy.mock.calls.at(-1)?.[0] as {
      externalLink?: {href: string};
    };
    expect(props.externalLink).toBeDefined();
    expect(props.externalLink?.href).toBe('https://doi.org/10.1234/abcd');
  });

  it('passes no externalLink when the article has no DOI', () => {
    mockArticleDetail.mockReturnValue({data: {doi: null}});
    renderPanel('article-2');

    const props = pdfViewerSpy.mock.calls.at(-1)?.[0] as {
      externalLink?: {href: string};
    };
    expect(props.externalLink).toBeUndefined();
  });
});

describe('RunPdfContent — re-parse follows the role that may write article files', () => {
  const parsedFile = {id: 'f1', extractionStatus: 'parsed', fileRole: 'MAIN'};

  const menuItems = () => (pdfViewerSpy.mock.calls.at(-1)?.[0] as {toolbarMenuItems?: unknown}).toolbarMenuItems;

  it.each(['manager', 'reviewer', 'consensus'])('offers re-parse to a %s', (role) => {
    mockSelectedFile.mockReturnValue(parsedFile);
    mockRole.mockReturnValue(role);
    mockArticleDetail.mockReturnValue({data: {doi: null}});
    renderPanel('article-3');

    expect(menuItems()).toBeDefined();
  });

  it.each(['viewer', null])('offers no re-parse to role %s', (role) => {
    mockSelectedFile.mockReturnValue(parsedFile);
    mockRole.mockReturnValue(role);
    mockArticleDetail.mockReturnValue({data: {doi: null}});
    renderPanel('article-4');

    expect(menuItems()).toBeUndefined();
  });
});

describe('RunPdfContent — a stored file that is no PDF', () => {
  const replaceFile = () => (pdfViewerSpy.mock.calls.at(-1)?.[0] as {replaceFile?: unknown}).replaceFile;

  it.each([
    ['reviewer', true],
    ['viewer', false],
  ])('a %s: can replace it: %s', (role, can) => {
    mockSelectedFile.mockReturnValue({id: 'f1', extractionStatus: 'parse_failed', fileRole: 'MAIN'});
    mockRole.mockReturnValue(role);
    mockArticleDetail.mockReturnValue({data: {doi: null}});
    renderPanel('article-5');

    expect(Boolean(replaceFile())).toBe(can);
  });
});
