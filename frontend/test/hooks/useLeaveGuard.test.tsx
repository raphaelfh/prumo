/**
 * The leave guard, driven the way a page will drive it: a harness page holds
 * "unsaved edits" and every way out of the shell is the real component or
 * hook (rail, drawer, G shortcuts, the settings chord, the project switcher,
 * the user menu, both sign-outs). Each exit gets both answers.
 *
 * The harness stands in for a page; nothing real calls the guard with unsaved
 * edits before the protocol page does.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {useState} from 'react';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {MobileSidebar} from '@/components/layout/MobileSidebar';
import {ProjectSidebar} from '@/components/layout/ProjectSidebar';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {useGlobalShortcuts} from '@/hooks/useGlobalShortcuts';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';
import {modifierKey} from '@/lib/platform';
import {layout} from '@/lib/copy/layout';
import {project as projectCopy} from '@/lib/copy/project';
import {createProject} from '@/services/projectsService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

const signOut = vi.fn().mockResolvedValue(undefined);

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut}),
}));
vi.mock('@/hooks/useNavigation', () => ({
  useUserProfile: () => ({user: {name: 'Raphael', email: 'r@x.dev', avatar: '', initials: 'R'}}),
}));
vi.mock('@/hooks/useProjectsQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useProjectsQuery')>()),
  useProjectsQuery: () => ({
    data: [
      {id: 'p1', name: 'Alpha', is_active: true},
      {id: 'p2', name: 'Beta', is_active: true},
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));
// Not exits of the shell: the footer's feedback and theme buttons.
vi.mock('@/components/feedback/FeedbackButton', () => ({FeedbackButton: () => null}));
vi.mock('@/components/layout/ThemeToggle', () => ({ThemeToggle: () => null}));

const MOD = modifierKey() === 'metaKey' ? 'Meta' : 'Control';
const START = '/projects/p1?tab=protocol';

function Page({dirty, stays}: {dirty: boolean; stays: (to: string) => boolean}) {
  useLeaveGuard(dirty, stays);
  return <p>The page</p>;
}

function Where() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

interface TreeProps {
  dirty: boolean;
  stays?: (to: string) => boolean;
  page?: boolean;
  drawer?: boolean;
  switcherOpen?: boolean;
}

/** The drawer with its real open state, readable from the test. */
function Drawer() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <MobileSidebar open={open} onOpenChange={setOpen} projectId="p1" activeTab="protocol" projectName="Alpha" />
      <output data-testid="drawer">{open ? 'open' : 'closed'}</output>
    </>
  );
}

function Chrome({drawer, switcherOpen}: Pick<TreeProps, 'drawer' | 'switcherOpen'>) {
  useNavigationShortcuts({projectId: 'p1', onToggleSidebar: vi.fn(), onOpenProjectSwitcher: vi.fn()});
  useGlobalShortcuts();
  return drawer ? (
    <Drawer />
  ) : (
    <ProjectSidebar projectId="p1" activeTab="protocol" projectName="Alpha" switcherOpen={switcherOpen} />
  );
}

function Tree({dirty, stays = () => false, page = true, drawer, switcherOpen}: TreeProps) {
  return (
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[START]}>
          <SidebarProvider>
            <Chrome drawer={drawer} switcherOpen={switcherOpen} />
            {page && <Page dirty={dirty} stays={stays} />}
            <LeaveGuardDialog />
            <Where />
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const url = () => screen.getByTestId('url').textContent;
const question = () => screen.queryByRole('alertdialog');

async function answerLeave() {
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: layout.leaveConfirm}));
}

async function openUserMenu() {
  await userEvent.click(screen.getByRole('button', {name: /Raphael/}));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createProject).mockResolvedValue({ok: true, data: {projectId: 'new-1'}});
});

describe('leave guard: every way out asks first', () => {
  const exits: Array<{name: string; props?: Partial<TreeProps>; go: () => Promise<unknown>; lands: string}> = [
    {
      name: 'rail item',
      go: () => userEvent.click(screen.getByRole('button', {name: 'Articles'})),
      lands: '/projects/p1?tab=articles',
    },
    {
      name: 'phone menu item',
      props: {drawer: true},
      go: () => userEvent.click(screen.getByRole('button', {name: 'Articles'})),
      lands: '/projects/p1?tab=articles',
    },
    {name: 'G A', go: () => userEvent.keyboard('ga'), lands: '/projects/p1?tab=articles'},
    {name: 'G H', go: () => userEvent.keyboard('gh'), lands: '/'},
    {name: 'mod+,', go: () => userEvent.keyboard(`{${MOD}>},{/${MOD}}`), lands: '/settings'},
    {
      name: 'switcher: another project',
      props: {switcherOpen: true},
      go: () => userEvent.click(screen.getByRole('menuitem', {name: /Beta/})),
      lands: '/projects/p2',
    },
    {
      name: 'switcher: a project just created',
      props: {switcherOpen: true},
      go: async () => {
        await userEvent.click(screen.getByRole('menuitem', {name: layout.createNewProject}));
        await userEvent.type(await screen.findByPlaceholderText(projectCopy.addDialogNamePlaceholder), 'Fresh review');
        await userEvent.click(screen.getByRole('button', {name: projectCopy.addDialogCreateProject}));
        await waitFor(() => expect(createProject).toHaveBeenCalledTimes(1));
      },
      lands: '/projects/new-1',
    },
    {
      name: 'switcher: back to projects',
      props: {switcherOpen: true},
      go: () => userEvent.click(screen.getByRole('menuitem', {name: layout.backToProjects})),
      lands: '/',
    },
    {
      name: 'user menu: Settings',
      go: async () => {
        await openUserMenu();
        await userEvent.click(screen.getByRole('menuitem', {name: /Settings/}));
      },
      lands: '/settings',
    },
    {
      name: 'user menu: Projects',
      go: async () => {
        await openUserMenu();
        await userEvent.click(screen.getByRole('menuitem', {name: layout.backToProjects}));
      },
      lands: '/',
    },
  ];

  it.each(exits)('$name asks before leaving unsaved edits', async ({props, go, lands}) => {
    render(<Tree dirty {...props} />);

    await go();

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(url()).toBe(START);

    await answerLeave();

    await waitFor(() => expect(url()).toBe(lands));
    expect(question()).toBeNull();
  });

  it.each(exits)('$name stays when the answer is Keep editing', async ({props, go}) => {
    render(<Tree dirty {...props} />);

    await go();
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', {name: layout.leaveStay}));

    await waitFor(() => expect(question()).toBeNull());
    expect(url()).toBe(START);
  });
});

describe('leave guard: sign-out', () => {
  const signOuts: Array<{name: string; go: () => Promise<unknown>}> = [
    {
      name: 'user menu: Sign out',
      go: async () => {
        await openUserMenu();
        await userEvent.click(screen.getByRole('menuitem', {name: /Sign out/}));
      },
    },
    {name: 'mod+shift+Q', go: () => userEvent.keyboard(`{${MOD}>}{Shift>}q{/Shift}{/${MOD}}`)},
  ];

  it.each(signOuts)('$name asks before the session ends', async ({go}) => {
    render(<Tree dirty />);

    await go();

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
    expect(url()).toBe(START);

    await answerLeave();

    // AuthContext.signOut navigates to /auth itself; nothing here does it twice.
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(url()).toBe(START);
  });

  it.each(signOuts)('$name never signs out after Keep editing', async ({go}) => {
    render(<Tree dirty />);

    await go();
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: layout.leaveStay}));

    await waitFor(() => expect(question()).toBeNull());
    expect(signOut).not.toHaveBeenCalled();
    expect(url()).toBe(START);
  });

  it.each(signOuts)('$name: a failed sign-out says so and the next exit still asks', async ({go}) => {
    signOut.mockRejectedValueOnce(new Error('network'));
    render(<Tree dirty />);

    await go();
    await answerLeave();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(layout.signOutFailed));
    expect(url()).toBe(START);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(url()).toBe(START);
  });

  it('signs out at once when nothing is unsaved', async () => {
    render(<Tree dirty={false} />);

    await openUserMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: /Sign out/}));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(question()).toBeNull();
  });
});

describe('leave guard: focus and the phone drawer', () => {
  it('lets go of the element that asked once focus is back on it', async () => {
    render(<Tree dirty />);
    const item = screen.getByRole('button', {name: 'Articles'});

    await userEvent.click(item);
    expect(useLeaveGuardStore.getState().asker).toBe(item);
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: layout.leaveStay}));

    await waitFor(() => expect(item).toHaveFocus());
    expect(useLeaveGuardStore.getState().asker).toBeNull();
  });

  it('returns focus to the rail item that asked after Keep editing', async () => {
    render(<Tree dirty />);
    const item = screen.getByRole('button', {name: 'Articles'});

    await userEvent.click(item);
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: layout.leaveStay}));

    await waitFor(() => expect(question()).toBeNull());
    expect(item).toHaveFocus();
  });

  it('keeps the drawer open, and focus on its item, after Keep editing', async () => {
    render(<Tree dirty drawer />);
    const item = screen.getByRole('button', {name: 'Articles'});

    await userEvent.click(item);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByTestId('drawer')).toHaveTextContent('open');

    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: layout.leaveStay}));

    await waitFor(() => expect(question()).toBeNull());
    expect(screen.getByTestId('drawer')).toHaveTextContent('open');
    expect(item).toHaveFocus();
  });

  it('Escape answers only the question, not the drawer under it', async () => {
    render(<Tree dirty drawer />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(question()).toBeNull());
    expect(screen.getByTestId('drawer')).toHaveTextContent('open');
    expect(url()).toBe(START);
  });

  it('closes the drawer only when the navigation runs', async () => {
    render(<Tree dirty drawer />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    await answerLeave();

    await waitFor(() => expect(url()).toBe('/projects/p1?tab=articles'));
    expect(screen.getByTestId('drawer')).toHaveTextContent('closed');
  });

  it('closes the drawer at once when nothing is unsaved', async () => {
    render(<Tree dirty={false} drawer />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));

    expect(url()).toBe('/projects/p1?tab=articles');
    expect(screen.getByTestId('drawer')).toHaveTextContent('closed');
  });
});

describe('leave guard: behaviour', () => {
  it('Keep editing stays and asks again next time', async () => {
    render(<Tree dirty />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: layout.leaveStay}));
    await waitFor(() => expect(question()).toBeNull());

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(url()).toBe(START);
  });

  it('does not ask for another view of the same page, nor when nothing is unsaved', async () => {
    const {rerender} = render(<Tree dirty stays={(to) => to.startsWith('/projects/p1?tab=protocol')} />);

    await userEvent.keyboard('gp');
    expect(question()).toBeNull();

    rerender(<Tree dirty={false} />);
    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));

    expect(question()).toBeNull();
    expect(url()).toBe('/projects/p1?tab=articles');
  });

  it('asks the browser before a reload only while there are unsaved edits', () => {
    const {rerender} = render(<Tree dirty />);

    const whileDirty = new Event('beforeunload', {cancelable: true});
    fireEvent(window, whileDirty);
    expect(whileDirty.defaultPrevented).toBe(true);

    rerender(<Tree dirty={false} />);
    const whenClean = new Event('beforeunload', {cancelable: true});
    fireEvent(window, whenClean);
    expect(whenClean.defaultPrevented).toBe(false);
  });

  it('forgets a waiting navigation when the page goes away', async () => {
    const {rerender} = render(<Tree dirty />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    rerender(<Tree dirty page={false} />);

    await waitFor(() => expect(question()).toBeNull());
    expect(url()).toBe(START);
    // Nothing is guarded any more: the next exit goes straight through.
    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(url()).toBe('/projects/p1?tab=articles');
  });

  it('runs the waiting navigation when the edits are saved meanwhile', async () => {
    const {rerender} = render(<Tree dirty />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    rerender(<Tree dirty={false} />);

    await waitFor(() => expect(url()).toBe('/projects/p1?tab=articles'));
    expect(question()).toBeNull();
  });

  it('is not dropped by a new stays function on every render', async () => {
    const {rerender} = render(<Tree dirty stays={() => false} />);

    await userEvent.click(screen.getByRole('button', {name: 'Articles'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    rerender(<Tree dirty stays={() => false} />);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
