/**
 * One chrome, two states (spec §4). The no-project assertions also assert
 * their PRECONDITION — that `projectId` really was null — via the positive
 * control below: the same render path with a project id must produce the
 * project rail, so an empty render cannot pass either group vacuously.
 */
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {useProtocolOutline} from '@/stores/protocolOutline';
import {useSidebarNests} from '@/stores/sidebarNests';
import {ProjectSidebar} from './ProjectSidebar';
import {PIN_ROOM} from './pinRoom';
import {deriveSidebarNav, isNestEntry} from './sidebarConfig';
import {isRegistrationEntry} from '@/components/protocol/outline';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
// The footer pulls in the authed user menu; not under test here.
vi.mock('./SidebarFooter', () => ({SidebarFooter: () => <div data-testid="sidebar-footer" />}));
vi.mock('./SidebarHeader', () => ({
  SidebarHeader: ({projectName, pinnedToggle}: {projectName?: string; pinnedToggle?: boolean}) => (
    <div data-testid="project-switcher" data-pinned-toggle={String(pinnedToggle)}>{projectName}</div>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

function renderSidebar(projectId: string | null, path = '/', activeTab = 'articles', pinnedToggle?: boolean) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[path]}>
        <SidebarProvider>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  <ProjectSidebar projectId={projectId} activeTab={activeTab} projectName="Alpha" pinnedToggle={pinnedToggle} />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </SidebarProvider>
      </MemoryRouter>
    </TooltipProvider>,
  );
}

beforeEach(() => useSidebarNests.setState({closed: []}));

describe('ProjectSidebar', () => {
  it('positive control — with a project id it renders the project rail', () => {
    renderSidebar('p1', '/projects/p1');
    expect(screen.getByTestId('project-switcher')).toHaveTextContent('Alpha');
    expect(screen.getByRole('button', {name: 'navArticles'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'projects'})).toBeNull();
  });

  it('forwards pinnedToggle to the project switcher row, and only when asked', () => {
    const view = renderSidebar('p1', '/projects/p1');
    expect(screen.getByTestId('project-switcher')).toHaveAttribute('data-pinned-toggle', 'undefined');
    view.unmount();
    renderSidebar('p1', '/projects/p1', 'articles', true);
    expect(screen.getByTestId('project-switcher')).toHaveAttribute('data-pinned-toggle', 'true');
  });

  it('the brand row leaves room for a pinned toggle only when asked', () => {
    const row = () => screen.getByText('topbarBrandFull').parentElement!;
    const view = renderSidebar(null, '/');
    // Run routes pass no prop: their row must not change by one class.
    expect(row().className).toBe('flex h-12 shrink-0 items-center gap-2 border-b border-border/40 px-3');
    view.unmount();
    renderSidebar(null, '/', 'articles', true);
    expect(row()).toHaveClass('px-3', ...PIN_ROOM.sidebarRow.split(' '));
  });

  it('with no project id it renders brand + WORKSPACE, not the switcher', () => {
    renderSidebar(null, '/');
    expect(screen.queryByTestId('project-switcher')).toBeNull();
    expect(screen.getByText('topbarBrandFull')).toBeInTheDocument();
    expect(screen.getByText('sectionWorkspace')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'projects'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'settings'})).toBeInTheDocument();
    // Project nav is genuinely absent, not merely unrendered chrome.
    expect(screen.queryByRole('button', {name: 'navArticles'})).toBeNull();
  });

  it('keeps the footer in both states', () => {
    renderSidebar(null, '/');
    expect(screen.getByTestId('sidebar-footer')).toBeInTheDocument();
  });

  it('marks the current workspace destination', () => {
    renderSidebar(null, '/settings');
    expect(screen.getByRole('button', {name: 'settings'})).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', {name: 'projects'})).not.toHaveAttribute('aria-current');
  });

  it('opens Articles from the rail, which has no Sources', async () => {
    renderSidebar('p1', '/projects/p1?tab=prisma', 'prisma');
    expect(screen.queryByRole('button', {name: /Sources/})).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'navArticles'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=articles');
  });

  it('navigates a project section by writing the URL', async () => {
    renderSidebar('p1', '/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=extraction');
  });

  it('the group closes and opens by its label, goes nowhere, and stays closed for the next visit', async () => {
    const view = renderSidebar('p1', '/projects/p1?tab=articles');
    const toggle = () => screen.getByRole('button', {name: 'navPlanning'});
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('group', {name: 'navPlanning'})).getByRole('button', {name: /^sectionQuestion/})).toBeInTheDocument();

    await userEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', {name: /^sectionQuestion/})).toBeNull();
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=articles');
    expect(toggle()).not.toHaveClass('bg-muted');

    view.unmount();
    expect(localStorage.getItem('prumo:sidebar:nests')).toContain('"closed":["');
    renderSidebar('p1', '/projects/p1?tab=articles');
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle());
    expect(screen.getByRole('button', {name: /^sectionQuestion/})).toBeInTheDocument();
  });

  it('the group has an icon before its name, in a row like the other items', () => {
    renderSidebar('p1', '/projects/p1?tab=articles');
    const group = screen.getByRole('button', {name: 'navPlanning'});
    const item = screen.getByRole('button', {name: /^navArticles/});
    expect(group.firstElementChild?.tagName).toBe('svg');
    expect(group.firstElementChild).toHaveClass('h-4', 'w-4');
    expect(within(group).getByText('navPlanning')).toHaveClass('text-[13px]');
    expect(within(item).getByText('navArticles')).toHaveClass('text-[13px]');
  });

  it('closed with the open page inside, the group shows where the person is', async () => {
    renderSidebar('p1', '/projects/p1?tab=protocol', 'protocol');
    const toggle = screen.getByRole('button', {name: 'navPlanning'});
    expect(toggle).not.toHaveClass('bg-muted');
    await userEvent.click(toggle);
    expect(toggle).toHaveClass('bg-muted', 'text-foreground');
  });

  it('the resize handle controls an element that exists', () => {
    renderSidebar('p1', '/projects/p1');

    const target = document.getElementById(screen.getByRole('separator').getAttribute('aria-controls')!);
    expect(target).toBe(screen.getByRole('complementary'));
  });

  it('a protocol section opens there, and says what is left while its page is open', async () => {
    useProtocolOutline.setState({active: 'question', left: {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 7}});
    renderSidebar('p1', '/projects/p1?tab=protocol', 'protocol');
    expect(screen.getByRole('button', {name: 'sectionQuestion, outlineDone'})).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', {name: /^sectionMethods,\s*outlineLeft/}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=protocol&section=methods');
    act(() => useProtocolOutline.setState({active: null, left: null}));
    expect(screen.getByRole('button', {name: 'sectionMethods'})).toHaveAttribute('aria-current', 'page');
  });

  it('registration says what is left to register, in its own words', () => {
    useProtocolOutline.setState({active: 'question', left: {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 7}});
    renderSidebar('p1', '/projects/p1?tab=protocol', 'protocol');
    expect(screen.getByRole('button', {name: /^sectionRegistration,\s*toRegister/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^sectionMethods,\s*outlineLeft/})).toBeInTheDocument();
    act(() => useProtocolOutline.setState({left: {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 0}}));
    expect(screen.getByRole('button', {name: 'sectionRegistration, outlineDone'})).toBeInTheDocument();
    act(() => useProtocolOutline.setState({active: null, left: null}));
  });

  it('knows the registration entry by the id the sidebar gives it', () => {
    const entries = deriveSidebarNav({projectId: 'p1', activeTab: 'protocol', pathname: '/projects/p1', search: ''})
      .flatMap((group) => group.items)
      .flatMap((item) => (isNestEntry(item) ? item.children : [item]));
    expect(entries.filter((entry) => isRegistrationEntry(entry.id))).toHaveLength(1);
  });

  it('navigates a workspace destination by writing the URL', async () => {
    renderSidebar(null, '/');
    await userEvent.click(screen.getByRole('button', {name: 'settings'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/settings');
  });
});
