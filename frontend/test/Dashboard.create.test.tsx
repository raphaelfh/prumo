/**
 * Creating a project from the hub: an idea opens Protocol, records open Articles, and nothing typed
 * is lost when the create or the list read fails. Same hook backs the sidebar switcher.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/hooks/useArchiveProject', () => ({useArchiveProject: () => ({mutate: vi.fn()})}));
/** What the list read answers: a test changes it under an open dialog. */
const list = vi.hoisted(() => ({isLoading: false, isError: false}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [], ...list, refetch: vi.fn()}),
  projectsListKey: (userId: string) => ['projects', 'list', {userId}],
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {toast} from 'sonner';

import {newProject} from '@/lib/copy/newProject';
import {protocolStart} from '@/lib/copy/protocolStart';
import {SidebarHeader} from '@/components/layout/SidebarHeader';
import {layout} from '@/lib/copy/layout';
import Dashboard from '@/pages/Dashboard';
import {createProject} from '@/services/projectsService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {clearAllStartText} from '@/stores/protocolStartText';

function Where() {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
}

function renderHub({withSidebar = false} = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<>{withSidebar && <SidebarHeader/>}<Dashboard/><Where/></>}/>
          <Route path="/projects/:projectId" element={<Where/>}/>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {redraw: () => view.rerender(tree())};
}

const newButton = () => screen.getByRole('button', {name: 'New Project', hidden: true});
const idea = () => screen.getByRole('textbox', {name: protocolStart.label});
const press = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole('button', {name}));

async function typeIdea(user: ReturnType<typeof userEvent.setup>) {
  await user.click(newButton());
  await user.type(await screen.findByRole('textbox', {name: protocolStart.label}), 'Fresh review');
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(list, {isLoading: false, isError: false});
  clearAllStartText();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  vi.mocked(createProject).mockResolvedValue({ok: true, data: {projectId: 'new-1'}});
});

describe('creating a project from the hub', () => {
  it('an idea opens Protocol, once', async () => {
    const user = userEvent.setup();
    renderHub();

    await typeIdea(user);
    await press(user, protocolStart.draft);

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/new-1?tab=protocol'));
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(createProject).toHaveBeenCalledWith('Fresh review');
  });

  it('with records it opens Articles', async () => {
    const user = userEvent.setup();
    renderHub();

    await user.click(newButton());
    await press(user, newProject.records);
    await user.keyboard('My records{Enter}');

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/new-1?tab=articles'));
    expect(createProject).toHaveBeenCalledWith('My records');
  });

  it('a failed creation keeps the dialog and the idea', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: false, error: new Error('rpc failed')});
    const user = userEvent.setup();
    renderHub();

    await typeIdea(user);
    await press(user, protocolStart.draft);

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
    expect(idea()).toHaveValue('Fresh review');
  });

  it('closed with Escape while creating; it fails; opened again: the idea is there', async () => {
    let finish = (_result: Awaited<ReturnType<typeof createProject>>): void => undefined;
    vi.mocked(createProject).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    renderHub();

    await typeIdea(user);
    await press(user, protocolStart.draft);
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(newButton()).toHaveFocus());

    await act(async () => finish({ok: false, error: new Error('rpc failed')}));
    expect(toast.error).toHaveBeenCalled();
    await user.click(newButton());
    expect(await screen.findByRole('textbox', {name: protocolStart.label})).toHaveValue('Fresh review');
  });

  it('with records, closed with Escape while creating; it fails; opened again: the name is there', async () => {
    let finish = (_result: Awaited<ReturnType<typeof createProject>>): void => undefined;
    vi.mocked(createProject).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    renderHub();
    await user.click(newButton());
    await press(user, newProject.records);
    await user.keyboard('My records{Enter}');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => finish({ok: false, error: new Error('rpc failed')}));
    await user.click(newButton());
    await press(user, newProject.records);

    expect(screen.getByRole('textbox', {name: newProject.nameLabel})).toHaveValue('My records');
  });

  it('while the hub creates, the sidebar dialog says so, is read-only and sends nothing', async () => {
    let finish = (_result: Awaited<ReturnType<typeof createProject>>): void => undefined;
    vi.mocked(createProject).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    renderHub({withSidebar: true});
    await typeIdea(user);
    await press(user, protocolStart.draft);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getAllByRole('button').find((b) => b.getAttribute('aria-keyshortcuts') === 'G S')!);
    await user.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
    await screen.findByRole('dialog');

    expect(screen.getByRole('status')).toHaveTextContent(newProject.creating);
    expect(idea()).toHaveAttribute('readonly');
    expect(screen.getByRole('button', {name: protocolStart.draft})).toBeDisabled();
    await user.type(idea(), ' more');
    expect(idea()).toHaveValue('Fresh review');
    expect(createProject).toHaveBeenCalledTimes(1);
    await act(async () => finish({ok: false, error: new Error('rpc failed')}));
    expect(idea()).not.toHaveAttribute('readonly');
  });

  it.each(['isLoading', 'isError'] as const)('a list read that is %s keeps the dialog and its text', async (state) => {
    const user = userEvent.setup();
    const {redraw} = renderHub();
    await typeIdea(user);

    list[state] = true;
    redraw();

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(idea()).toHaveValue('Fresh review');
  });
});
