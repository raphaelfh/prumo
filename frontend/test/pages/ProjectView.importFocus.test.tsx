/** The import dialogs open by state, with no trigger: closing gives the focus back to what opened them. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'manager', isLoading: false})}));
vi.mock('@/hooks/useZoteroIntegration', () => ({
  useZoteroIntegration: () => ({data: {id: 'z1'}}),
}));
vi.mock('@/hooks/useZoteroImport', () => ({
  useZoteroImport: () => ({
    collections: [],
    collectionsRead: 'done',
    listCollections: vi.fn(),
    currentJobId: null,
    importing: false,
    progress: null,
    startImport: vi.fn(),
    cancelImport: vi.fn(),
    resetProgress: vi.fn(),
  }),
}));
// The Articles list's own menu, without the table around it.
vi.mock('@/components/articles/ArticlesList', async () => {
  const {ImportMenu} = await import('@/components/articles/ImportMenu');
  return {
    ArticlesList: ({onOpenImport}: {onOpenImport: (method: 'pubmed' | 'ris' | 'zotero') => void}) => (
      <ImportMenu projectId="p1" onSelect={onOpenImport}>
        <button type="button">Import articles</button>
      </ImportMenu>
    ),
  };
});

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {OPEN_ZOTERO_IMPORT} from '@/lib/zoteroLinks';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

beforeEach(() => {
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'P'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

function Entry() {
  return <output data-testid="state">{JSON.stringify(useLocation().state)}</output>;
}

function renderAt(tab: string, state?: unknown) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{pathname: '/projects/p1', search: `?tab=${tab}`, state}]}>
        <ProjectProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectView/>}/>
          </Routes>
          <Entry/>
        </ProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('coming back from the Zotero settings', () => {
  it('goes on with the Zotero import, once', async () => {
    const user = renderAt('articles', OPEN_ZOTERO_IMPORT);
    await screen.findByRole('dialog', {name: 'Import from Zotero'});
    expect(screen.getByTestId('state')).toHaveTextContent('null');
    await user.keyboard('{Escape}');
    await closed();
  });
});

const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('closing an import dialog', () => {
  it.each(['PubMed file or IDs', 'File from a reference manager', 'Zotero library'])(
    'on Articles, %s: Escape gives the focus back to the menu button',
    async (item) => {
      const user = renderAt('articles');
      const trigger = await screen.findByRole('button', {name: 'Import articles'});
      trigger.focus();
      await user.keyboard('{Enter}');
      (await screen.findByRole('menuitem', {name: item})).focus();
      await user.keyboard('{Enter}');
      await screen.findByRole('dialog');
      await user.keyboard('{Escape}');
      await closed();
      await waitFor(() => expect(trigger).toHaveFocus());
    },
  );

  it('gives the focus to the page content when the opener is gone', async () => {
    const user = renderAt('articles');
    const trigger = await screen.findByRole('button', {name: 'Import articles'});
    const content = trigger.closest<HTMLElement>('.overflow-y-auto')!.parentElement!.closest<HTMLElement>('.overflow-y-auto')!;
    // Focusable at all times, it would take the focus from a click in any tab.
    expect(content).not.toHaveAttribute('tabindex');
    trigger.focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('menuitem', {name: 'PubMed file or IDs'})).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    // As the empty state's button goes once an import brought articles.
    trigger.remove();
    await user.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(content).toHaveFocus());
    act(() => content.blur());
    expect(content).not.toHaveAttribute('tabindex');
  });
});
