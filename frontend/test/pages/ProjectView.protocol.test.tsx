/** ProjectView mounts the protocol page per project: nothing of one project reaches the next. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import ProjectView from '@/pages/ProjectView';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
function Switcher() {
  const go = useGuardedNavigate();
  return (
    <button type="button" onClick={() => go('/projects/p2?tab=protocol')}>
      open p2
    </button>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadProjectById).mockImplementation((async (id: string) => ({
    ok: true,
    data: {id, name: `Project ${id}`, description: null, review_title: null, condition_studied: null},
  })) as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('ProjectView protocol tab', () => {
  it('another project starts clean', async () => {
    const one = createProtocolServer({review_title: 'First project title'}, 'p1');
    const two = createProtocolServer({review_title: 'Second project title'}, 'p2');
    server.use(...one.handlers, ...two.handlers);
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
          <ProjectProvider>
            <HeaderActionsProvider>
              <Slot />
              <Routes>
                <Route path="/projects/:projectId" element={<ProjectView />} />
              </Routes>
              <LeaveGuardDialog />
              <Switcher />
            </HeaderActionsProvider>
          </ProjectProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const title = await screen.findByLabelText('Title');
    expect(title).toHaveValue('First project title');
    fireEvent.change(title, {target: {value: 'Edited in p1'}});
    expect(within(screen.getByTestId('slot')).getByRole('button', {name: 'Save'})).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'open p2'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave without saving'}));

    expect(await screen.findByDisplayValue('Second project title')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Edited in p1')).toBeNull();
    expect(within(screen.getByTestId('slot')).queryByRole('button', {name: 'Save'})).toBeNull();

    fireEvent.change(screen.getByLabelText('Title'), {target: {value: 'Edited in p2'}});
    await userEvent.click(within(screen.getByTestId('slot')).getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await vi.waitFor(() => expect(two.saves()).toHaveLength(1));
    expect(two.saves()[0]).toMatchObject({base_version: 3, fields: {review_title: 'Edited in p2'}});
    expect(one.saves()).toHaveLength(0);
  });

  it('leaving for a project whose read is cached asks first, then shows its own text with no leftover edit', async () => {
    const one = createProtocolServer({review_title: 'First project title'}, 'p1');
    const two = createProtocolServer({review_title: 'Second project title'}, 'p2');
    server.use(...one.handlers, ...two.handlers);
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    // Visited before: its read is in the cache, so nothing makes the page unmount on its way.
    client.setQueryData(protocolKeys.document('p2'), protocolReadWith({review_title: 'Second project title'}));
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
          <ProjectProvider>
            <HeaderActionsProvider>
              <Slot />
              <Routes>
                <Route path="/projects/:projectId" element={<ProjectView />} />
              </Routes>
              <LeaveGuardDialog />
              <Switcher />
            </HeaderActionsProvider>
          </ProjectProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const title = await screen.findByLabelText('Title');
    fireEvent.change(title, {target: {value: 'Edited in p1'}});
    await userEvent.click(screen.getByRole('button', {name: 'open p2'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave without saving'}));
    expect(await screen.findByDisplayValue('Second project title')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Edited in p1')).toBeNull();
    expect(within(screen.getByTestId('slot')).queryByRole('button', {name: 'Save'})).toBeNull();
  });
});
