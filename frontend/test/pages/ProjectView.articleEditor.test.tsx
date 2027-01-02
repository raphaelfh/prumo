/**
 * ProjectView wires the URL's `articleEditor`/`articleId` params into
 * ArticlesSplitShell. `mode` is derived from `articleEditor`, but `articleId`
 * used to be forwarded unconditionally — so `?articleEditor=add&articleId=<x>`
 * produced `mode="add"` WITH a live articleId, letting the Document segment
 * enable and render another article's PDF beside a blank add form.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', () => ({
    loadProjectById: vi.fn(),
    loadProjectArticles: vi.fn(),
}));

const splitShellPropsSpy = vi.fn();
vi.mock('@/components/articles/ArticlesSplitShell', () => ({
    ArticlesSplitShell: (props: {mode: string | null; articleId: string | null}) => {
        splitShellPropsSpy(props);
        return <div data-testid="articles-split-shell"/>;
    },
}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

function renderAt(path: string) {
    // ProjectView polls a tracked PubMed import run through TanStack Query.
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <ProjectProvider>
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
    vi.mocked(loadProjectById).mockResolvedValue({
        ok: true,
        data: {id: 'p1', name: 'Project', description: null, review_title: null, condition_studied: null},
    } as never);
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('ProjectView article editor URL wiring', () => {
    it('passes articleId through in edit mode', async () => {
        renderAt('/projects/p1?tab=articles&articleEditor=edit&articleId=a1');

        await screen.findByTestId('articles-split-shell');

        expect(splitShellPropsSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({mode: 'edit', articleId: 'a1'}),
        );
    });

    it('does not forward articleId when mode is add, even if the URL carries one', async () => {
        renderAt('/projects/p1?tab=articles&articleEditor=add&articleId=some-other-uuid');

        await screen.findByTestId('articles-split-shell');

        expect(splitShellPropsSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({mode: 'add', articleId: null}),
        );
    });

    it('Add article asks first while a form holds something typed', async () => {
        renderAt('/projects/p1?tab=articles&articleEditor=edit&articleId=a1');
        await screen.findByTestId('articles-split-shell');
        const list = () => splitShellPropsSpy.mock.lastCall![0].list({onArticleClick: vi.fn()}).props;
        await waitFor(() => expect(list().onOpenAddArticle).toBeDefined());
        const page = {
            stays: (to: string) => to.includes('articleId=a1'),
            confirmed: vi.fn(),
            canSave: () => false,
            save: vi.fn(),
            savesItself: () => false, savesAsItGoes: () => false,
        };
        act(() => useLeaveGuardStore.setState({pages: [page]}));

        act(() => list().onOpenAddArticle());
        expect(splitShellPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({mode: 'edit', articleId: 'a1'}));
        act(() => useLeaveGuardStore.getState().waiting!.run());
        expect(splitShellPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({mode: 'add', articleId: null}));
        act(() => useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true));
    });
});
