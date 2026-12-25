/** The import dialogs open by state, with no trigger: closing gives the focus back to what opened them. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'manager', isLoading: false})}));
vi.mock('@/hooks/useZoteroIntegration', () => ({
  useZoteroIntegration: () => ({isConfigured: true, listCollections: async () => []}),
}));
vi.mock('@/hooks/useZoteroImport', () => ({
  useZoteroImport: () => ({
    collections: [],
    loadingCollections: false,
    listCollections: vi.fn(),
    currentJobId: null,
    importing: false,
    progress: null,
    startImport: vi.fn(),
    cancelImport: vi.fn(),
    resetProgress: vi.fn(),
  }),
}));
vi.mock('@/components/screening/ScreeningTab', async () => {
  const {PubMedImportButton} = await import('@/components/screening/ScreeningToolbarActions');
  return {
    ScreeningTab: ({onOpenPubmedImport}: {onOpenPubmedImport: () => void}) => (
      <PubMedImportButton onOpen={onOpenPubmedImport}/>
    ),
  };
});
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
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

beforeEach(() => {
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'P'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

function renderAt(tab: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/projects/p1?tab=${tab}`]}>
        <ProjectProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectView/>}/>
          </Routes>
        </ProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('closing an import dialog', () => {
  it.each(['PubMed IDs', 'RIS file', 'Zotero'])(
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

  it('on Screening, Escape gives the focus back to the button', async () => {
    const user = renderAt('screening');
    const trigger = await screen.findByRole('button', {name: 'Import from PubMed'});
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  // Safari does not focus a button on a mouse click: `fireEvent.click` leaves the focus alone too.
  it('on Screening, a button that was clicked without taking the focus gets it back', async () => {
    const user = renderAt('screening');
    const trigger = await screen.findByRole('button', {name: 'Import from PubMed'});
    fireEvent.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('gives the focus to the page content when the opener is gone', async () => {
    const user = renderAt('screening');
    const trigger = await screen.findByRole('button', {name: 'Import from PubMed'});
    const content = trigger.parentElement!;
    // Focusable at all times, it would take the focus from a click in any tab.
    expect(content).not.toHaveAttribute('tabindex');
    await user.click(trigger);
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
