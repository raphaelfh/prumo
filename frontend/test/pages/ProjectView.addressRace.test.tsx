/** In the browser's own history: what the project page takes out of its address never undoes a press. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import {useEffect} from 'react';
import {BrowserRouter, Route, Routes, useNavigate, type NavigateFunction} from 'react-router';
import {beforeEach, expect, it, vi} from 'vitest';

vi.mock('@/services/projectsService', () => ({loadProjectById: vi.fn(), loadProjectArticles: vi.fn()}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({isManager: true, role: 'manager'})}));
vi.mock('@/components/articles/ArticlesSplitShell', () => ({ArticlesSplitShell: () => <p>Articles</p>}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/screening/ScreeningTab', () => ({ScreeningTab: () => <p>Screening</p>}));
vi.mock('@/components/protocol/ProtocolPage', () => ({ProtocolPage: () => <p>Protocol</p>}));
vi.mock('@/hooks/useProjectSettings', () => ({useProjectSettings: () => ({project: null, loading: true, staleFields: []})}));

import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {OPEN_ZOTERO_IMPORT} from '@/lib/zoteroLinks';
import ProjectView from '@/pages/ProjectView';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';
import {PressBeforeEffects} from '@/test/helpers/PressBeforeEffects';

let navigate: NavigateFunction;
function Go() {
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  }, [go]);
  return null;
}

beforeEach(() => {
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'Project'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

it.each([
  {of: 'an article form of another section', at: 'tab=screening&articleEditor=add', left: '?tab=screening'},
  {of: 'an article form that names no article', at: 'tab=articles&articleEditor=edit', left: '?tab=articles'},
  {of: 'a section that moved', at: 'tab=settings&section=review', left: '?tab=protocol&section=overview'},
  {of: 'the import that Zotero interrupted', at: 'tab=articles', state: OPEN_ZOTERO_IMPORT, left: '?tab=articles'},
])('Protocol, pressed before $of is taken out of the address, stays; and it goes when the person comes back', async ({at, state, left}) => {
  window.history.pushState(null, '', '/projects/p1?tab=protocol');
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}})}>
      <BrowserRouter>
        <HeaderActionsProvider>
          <ProjectProvider>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectView />} />
            </Routes>
          </ProjectProvider>
        </HeaderActionsProvider>
        <PressBeforeEffects at={at} to="tab=protocol&section=methods" />
        <Go />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Protocol');

  await act(async () => void navigate(`?${at}`, {state}));
  expect(window.location.search).toBe('?tab=protocol&section=methods');

  await act(async () => window.history.back());
  await waitFor(() => {
    expect(window.location.search).toBe(left);
    expect(window.history.state).toMatchObject({usr: null});
  });
});
