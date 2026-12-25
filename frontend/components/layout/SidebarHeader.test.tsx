/**
 * The project switcher's FOUR states, kept distinct.
 *
 * Migrating the list onto the shared query deletes the hook's toast — the
 * read's only error surface today (`useProjectsList.ts:24`). With nothing in
 * its place a failed read renders as an empty menu, indistinguishable from an
 * account with no projects, on every route the sidebar is mounted on. On
 * `/projects/:id` the hub's own ErrorState is not mounted either, so nothing
 * anywhere would say the read failed.
 *
 * `open` is a controlled prop, so the menu is rendered without depending on
 * Radix pointer behaviour in jsdom.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));

const retry = vi.fn();
let listState: {projects: Array<{id: string; name: string}>; loading: boolean; isError: boolean};
vi.mock('@/hooks/useProjectsList', () => ({
  useProjectsList: () => ({...listState, retry, switchProject: vi.fn()}),
}));

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {PIN_ROOM} from '@/components/layout/pinRoom';
import {SidebarHeader} from '@/components/layout/SidebarHeader';
import {protocolStart} from '@/lib/copy/protocolStart';
import {createProject} from '@/services/projectsService';

const ALPHA = {id: 'p1', name: 'Alpha'};

function renderSwitcher(state: typeof listState) {
  listState = state;
  // The component calls `useQueryClient()` for its post-create invalidation,
  // which throws outside a provider even though nothing here creates a project.
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SidebarHeader open onOpenChange={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByRole('menu');
}

describe('SidebarHeader project switcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolved — lists the projects, and claims neither failure nor emptiness', () => {
    const menu = renderSwitcher({projects: [ALPHA], loading: false, isError: false});

    expect(within(menu).getByText('Alpha')).toBeInTheDocument();
    expect(within(menu).queryByRole('alert')).toBeNull();
    expect(within(menu).queryByText('No active projects')).toBeNull();
  });

  it('loading — names the wait instead of showing an unlabelled spinner', () => {
    const menu = renderSwitcher({projects: [], loading: true, isError: false});

    expect(within(menu).getByText('Loading projects…')).toBeInTheDocument();
    expect(within(menu).queryByRole('alert')).toBeNull();
    expect(within(menu).queryByText('No active projects')).toBeNull();
  });

  it('failed — says so, offers a retry, and does not read as an empty account', async () => {
    const menu = renderSwitcher({projects: [], loading: false, isError: true});

    expect(within(menu).getByRole('alert')).toHaveTextContent('Could not load projects.');
    expect(within(menu).queryByText('No active projects')).toBeNull();

    await userEvent.click(within(menu).getByRole('menuitem', {name: 'Try again'}));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('empty — says the visible list has no projects, without claiming the account has none', () => {
    // `useProjectsList` is filtered to `is_active`, so this same state also
    // covers an account whose projects are all archived — the copy must not
    // contradict that (final-review Finding 2).
    const menu = renderSwitcher({projects: [], loading: false, isError: false});

    expect(within(menu).getByText('No active projects')).toBeInTheDocument();
    expect(within(menu).queryByRole('alert')).toBeNull();
    expect(within(menu).queryByRole('menuitem', {name: 'Try again'})).toBeNull();
  });

  it('keeps Create and Back reachable while the read is failing', () => {
    const menu = renderSwitcher({projects: [], loading: false, isError: true});

    expect(within(menu).getByRole('menuitem', {name: 'Create new project'})).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', {name: 'Back to projects'})).toBeInTheDocument();
  });
});

describe('SidebarHeader row', () => {
  function row(pinnedToggle?: boolean) {
    listState = {projects: [ALPHA], loading: false, isError: false};
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidebarHeader projectName="Alpha" pinnedToggle={pinnedToggle} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return screen.getByRole('button', {name: /Alpha/}).parentElement!;
  }

  it('without pinnedToggle keeps exactly the class string the run routes have', () => {
    expect(row().className).toBe('h-12 flex items-center px-3 border-b border-border/40');
  });

  it('with pinnedToggle leaves room for the toggle', () => {
    expect(row(true)).toHaveClass('px-3', ...PIN_ROOM.sidebarRow.split(' '));
  });
});

describe('SidebarHeader create project', () => {
  it('navigates to the returned project exactly once', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: true, data: {projectId: 'new-1'}});
    const visits: string[] = [];
    function Where() {
      const location = useLocation();
      visits.push(`${location.pathname}${location.search}`);
      return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
    }
    listState = {projects: [], loading: false, isError: false};
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/old']}>
          <SidebarHeader open onOpenChange={() => {}} />
          <Routes>
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('menuitem', {name: 'Create new project'}));
    await user.type(await screen.findByRole('textbox', {name: protocolStart.label}), 'Fresh review');
    await user.click(screen.getByRole('button', {name: protocolStart.draft}));

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/new-1?tab=protocol'));
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(visits.filter((p) => p === '/projects/new-1?tab=protocol')).toHaveLength(1);
  });
});
