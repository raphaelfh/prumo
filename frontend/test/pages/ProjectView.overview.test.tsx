/** ProjectView renders the Overview tab itself, no longer the coming-soon placeholder. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/projectsService')>()),
    loadProjectById: vi.fn(),
    loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/overview/OverviewTab', () => ({
    OverviewTab: ({projectId, projectName, onOpenAddArticle}: {projectId: string; projectName: string; onOpenAddArticle: () => void}) => (
        <div data-testid="overview-tab" data-project-id={projectId} data-project-name={projectName}>
            <button type="button" onClick={onOpenAddArticle}>add article</button>
        </div>
    ),
}));
vi.mock('@/components/articles/ArticlesSplitShell', () => ({ArticlesSplitShell: () => <div data-testid="articles-shell"/>}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

function Where() {
    const location = useLocation();
    return <div data-testid="where">{location.search}</div>;
}

function renderAt(path: string) {
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <ProjectProvider>
                    <Routes>
                        <Route path="/projects/:projectId" element={<ProjectView/>}/>
                    </Routes>
                    <Where/>
                </ProjectProvider>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadProjectById).mockResolvedValue({
        ok: true,
        data: {id: 'p1', name: 'Project', description: null, review_title: null, condition_studied: null},
    } as never);
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('ProjectView overview tab', () => {
    it('renders the Overview for ?tab=overview and never the placeholder', async () => {
        renderAt('/projects/p1?tab=overview');

        expect(await screen.findByTestId('overview-tab')).toHaveAttribute('data-project-id', 'p1');
        expect(screen.getByTestId('overview-tab')).toHaveAttribute('data-project-name', 'Project');
        expect(screen.queryByText('Coming soon')).toBeNull();
    });

    it('lets the Overview open the manual article editor on Articles', async () => {
        renderAt('/projects/p1?tab=overview');

        await userEvent.click(await screen.findByRole('button', {name: 'add article'}));

        expect(screen.getByTestId('where').textContent).toContain('tab=articles');
        expect(screen.getByTestId('where').textContent).toContain('articleEditor=add');
    });
});
