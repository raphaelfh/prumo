/**
 * ProjectView's read states (spec §5.2): a slow or failed article read never
 * renders the list (so never the empty-project state); a failed project read
 * offers retry; a 403-class read is "no access", not "not found".
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Link, MemoryRouter, Route, Routes} from 'react-router';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/articles/ArticlesSplitShell', () => ({
  ArticlesSplitShell: ({list}: {list: (p: {onArticleClick: () => void}) => ReactNode}) => (
    <div>{list({onArticleClick: vi.fn()})}</div>
  ),
}));
vi.mock('@/components/articles/ArticlesList', () => ({
  ArticlesList: ({articles}: {articles: unknown[]}) => <div data-testid="articles-list">{articles.length} rows</div>,
}));
vi.mock('@/components/project/ProjectSettings', async () => {
  const {useState} = await import('react');
  return {
    ProjectSettings: ({projectId}: {projectId: string}) => {
      const [openedFor] = useState(projectId);
      return <p>settings of {openedFor}</p>;
    },
  };
});
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {articles as copy} from '@/lib/copy/articles';
import {project as projectCopy} from '@/lib/copy/project';
import {loadProjectArticles, loadProjectById, ProjectReadError} from '@/services/projectsService';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

const PROJECT = {id: 'p1', name: 'Project', description: null, review_title: null, condition_studied: null};

function renderView(path = '/projects/p1?tab=articles') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ProjectProvider>
          <Link to="/projects/p2?tab=settings">other project</Link>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectView/>}/>
          </Routes>
        </ProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: PROJECT} as never);
});

describe('Articles read states', () => {
  it('shows a loading skeleton, not the list, while the read is pending', async () => {
    vi.mocked(loadProjectArticles).mockReturnValue(new Promise(() => {}));
    renderView();

    expect(await screen.findByRole('status', {name: copy.listLoading})).toBeInTheDocument();
    expect(screen.queryByTestId('articles-list')).toBeNull();
  });

  it('shows an error with retry on a failed read, then the list after retry', async () => {
    vi.mocked(loadProjectArticles)
      .mockResolvedValueOnce({ok: false, error: new Error('boom')} as never)
      .mockResolvedValueOnce({ok: true, data: [{id: 'a1'}, {id: 'a2'}]} as never);
    const user = userEvent.setup();
    renderView();

    expect(await screen.findByText(copy.loadErrorTitle)).toBeInTheDocument();
    expect(screen.queryByTestId('articles-list')).toBeNull();

    await user.click(screen.getByRole('button', {name: /try again/i}));

    expect(await screen.findByTestId('articles-list')).toHaveTextContent('2 rows');
  });

  it('mounts the list with zero rows only after a successful empty read', async () => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
    renderView();

    expect(await screen.findByTestId('articles-list')).toHaveTextContent('0 rows');
  });
});

describe('Project read states', () => {
  beforeEach(() => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
  });

  it('another project opens its own Configuration, with nothing of the one before', async () => {
    renderView('/projects/p1?tab=settings');
    expect(await screen.findByText('settings of p1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', {name: 'other project'}));
    expect(await screen.findByText('settings of p2')).toBeInTheDocument();
  });

  it('not found', async () => {
    vi.mocked(loadProjectById).mockResolvedValue({ok: false, error: new ProjectReadError('x', 'not_found')});
    renderView();
    expect(await screen.findByText(projectCopy.viewNotFound)).toBeInTheDocument();
    // Somebody removed from the team meets this page too: the database hides the project from them.
    expect(screen.getByText(/You are no longer in this project, or it was deleted/)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: projectCopy.viewBackToProjects})).toHaveAttribute('href', '/');
  });

  it('forbidden is no-access, not not-found', async () => {
    vi.mocked(loadProjectById).mockResolvedValue({ok: false, error: new ProjectReadError('x', 'forbidden')});
    renderView();
    expect(await screen.findByText(projectCopy.viewForbiddenTitle)).toBeInTheDocument();
    expect(screen.queryByText(projectCopy.viewNotFound)).toBeNull();
  });

  it('a failed read offers retry', async () => {
    vi.mocked(loadProjectById)
      .mockResolvedValueOnce({ok: false, error: new ProjectReadError('x', 'failed')})
      .mockResolvedValueOnce({ok: true, data: PROJECT} as never);
    const user = userEvent.setup();
    renderView();

    expect(await screen.findByText(projectCopy.viewErrorTitle)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: /try again/i}));

    await waitFor(() => expect(screen.getByTestId('articles-list')).toBeInTheDocument());
  });
});
