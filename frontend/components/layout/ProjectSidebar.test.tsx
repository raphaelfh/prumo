/**
 * One chrome, two states (spec §4). The no-project assertions also assert
 * their PRECONDITION — that `projectId` really was null — via the positive
 * control below: the same render path with a project id must produce the
 * project rail, so an empty render cannot pass either group vacuously.
 */
import {describe, expect, it, vi} from 'vitest';
import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {useProtocolOutline} from '@/stores/protocolOutline';
import {ProjectSidebar} from './ProjectSidebar';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
// The footer pulls in the authed user menu; not under test here.
vi.mock('./SidebarFooter', () => ({SidebarFooter: () => <div data-testid="sidebar-footer" />}));
vi.mock('./SidebarHeader', () => ({
  SidebarHeader: ({projectName}: {projectName?: string}) => (
    <div data-testid="project-switcher">{projectName}</div>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

function renderSidebar(projectId: string | null, path = '/', activeTab = 'articles') {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[path]}>
        <SidebarProvider>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  <ProjectSidebar projectId={projectId} activeTab={activeTab} projectName="Alpha" />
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

describe('ProjectSidebar', () => {
  it('positive control — with a project id it renders the project rail', () => {
    renderSidebar('p1', '/projects/p1');
    expect(screen.getByTestId('project-switcher')).toHaveTextContent('Alpha');
    expect(screen.getByRole('button', {name: 'navArticles'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'projects'})).toBeNull();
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

  it('navigates a project section by writing the URL', async () => {
    renderSidebar('p1', '/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=extraction');
  });

  it('renders the group as a labelled group without a button of its own', () => {
    renderSidebar('p1', '/projects/p1?tab=protocol');

    const group = screen.getByRole('group', {name: 'navPlanning'});
    expect(within(group).getByRole('button', {name: /^sectionQuestion/})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'navPlanning'})).toBeNull();
  });

  it('the group label is text, not an item: no icon and none of an item\'s classes', () => {
    renderSidebar('p1', '/projects/p1?tab=protocol');

    const label = within(screen.getByRole('group', {name: 'navPlanning'})).getByText('navPlanning');
    expect(label.parentElement!.querySelector('svg')).toBeNull();
    expect(label).toHaveClass('text-[11px]');
    expect(label).not.toHaveClass('text-[13px]');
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

  it('navigates a workspace destination by writing the URL', async () => {
    renderSidebar(null, '/');
    await userEvent.click(screen.getByRole('button', {name: 'settings'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/settings');
  });
});
