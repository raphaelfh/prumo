/**
 * Creating a project from the hub opens it; a failed create keeps the dialog
 * and the typed name. Same hook backs the sidebar switcher's "New project".
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/hooks/useArchiveProject', () => ({useArchiveProject: () => ({mutate: vi.fn()})}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [], isLoading: false, isError: false, refetch: vi.fn()}),
  projectsListKey: (userId: string) => ['projects', 'list', {userId}],
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {toast} from 'sonner';

import {project as copy} from '@/lib/copy/project';
import Dashboard from '@/pages/Dashboard';
import {createProject} from '@/services/projectsService';

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}

function renderHub() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<><Dashboard/><Where/></>}/>
          <Route path="/projects/:projectId" element={<Where/>}/>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getAllByRole('button', {name: /new project|create project/i})[0]);
  await user.type(await screen.findByPlaceholderText(copy.addDialogNamePlaceholder), name);
  await user.click(screen.getByRole('button', {name: copy.addDialogCreateProject}));
}

beforeEach(() => vi.clearAllMocks());

describe('creating a project from the hub', () => {
  it('opens the returned project once', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: true, data: {projectId: 'new-1'}});
    const user = userEvent.setup();
    renderHub();

    await fillAndSubmit(user, 'Fresh review');

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/new-1'));
    expect(createProject).toHaveBeenCalledTimes(1);
  });

  it('stays in the dialog with the typed name when the create fails', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: false, error: new Error('rpc failed')});
    const user = userEvent.setup();
    renderHub();

    await fillAndSubmit(user, 'Fresh review');

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByTestId('where')).toHaveTextContent('/');
    expect(screen.getByPlaceholderText(copy.addDialogNamePlaceholder)).toHaveValue('Fresh review');
  });
});
