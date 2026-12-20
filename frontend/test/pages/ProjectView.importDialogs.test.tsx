/** The PubMed dialog is mounted in ProjectView; Screening's button opens that one. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/screening/ScreeningTab', async () => {
  const {PubMedImportButton} = await import('@/components/screening/ScreeningToolbarActions');
  return {
    ScreeningTab: ({onOpenPubmedImport}: {onOpenPubmedImport: () => void}) => (
      <PubMedImportButton onOpen={onOpenPubmedImport}/>
    ),
  };
});
vi.mock('@/components/screening/PubMedImportDialog', () => ({
  PubMedImportDialog: ({open}: {open: boolean}) => (open ? <div role="dialog" aria-label="pubmed dialog"/> : null),
}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

beforeEach(() => {
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'P'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('PubMedImportButton', () => {
  it('opens the PubMed dialog mounted in ProjectView', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
          <ProjectProvider>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectView/>}/>
            </Routes>
          </ProjectProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('dialog', {name: 'pubmed dialog'})).toBeNull();
    await userEvent.click(await screen.findByRole('button', {name: 'Import from PubMed'}));
    expect(screen.getByRole('dialog', {name: 'pubmed dialog'})).toBeInTheDocument();
  });
});
