/**
 * The URL is the only writer; the shell and ProjectContext both read it
 * through resolveProjectSection (spec 2026-12-20 §5.1).
 *
 * The harness mirrors AppShell minus chrome: the sidebar and the G+letter
 * shortcuts sit ABOVE ProjectProvider, exactly as in the app, so these tests
 * also pin that the provider writes nothing that could clobber a section the
 * rail just pushed or a redirect a child just made.
 */
import {useEffect, type ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams} from 'react-router';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {ProjectSidebar} from '@/components/layout/ProjectSidebar';
import {ProjectSettings} from '@/components/project/ProjectSettings';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';
import appShellSource from '@/components/layout/AppShell.tsx?raw';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));
vi.mock('@/components/layout/SidebarHeader', () => ({SidebarHeader: () => null}));
vi.mock('@/hooks/useProjectSettings', () => ({
  useProjectSettings: () => ({
    project: {id: 'p1', name: 'P'},
    loading: false,
    hasUnsavedChanges: false,
    updateProject: vi.fn(),
    saveProject: vi.fn(),
    loadProject: vi.fn(),
    staleFields: [],
    loadLatest: vi.fn(),
    keepMine: vi.fn(),
  }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({isManager: true})}));

function SectionProbe() {
  const {activeTab} = useProject();
  const location = useLocation();
  return (
    <>
      <output data-testid="section">{activeTab}</output>
      <output data-testid="search">{location.search}</output>
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>back</button>;
}

/** Stands in for any page that redirects on mount (see ProjectSettings). */
function RedirectChild() {
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', 'extraction');
        return next;
      },
      {replace: true},
    );
  }, [setSearchParams]);
  return null;
}

function OwnerProbe() {
  const [params] = useSearchParams();
  return (
    <output data-testid="owners">
      {['screeningTab', 'status', 'articleId'].map((key) => `${key}=${params.get(key)}`).join('|')}
    </output>
  );
}

const openSwitcher = vi.fn();

function ShellLike({children}: {children?: ReactNode}) {
  const {projectId, activeSection} = useShellLocation();
  useNavigationShortcuts({projectId, onToggleSidebar: () => {}, onOpenProjectSwitcher: openSwitcher});
  return (
    <>
      <ProjectSidebar projectId={projectId} activeTab={activeSection ?? ''} />
      <BackButton />
      <ProjectProvider>
        <SectionProbe />
        {children}
      </ProjectProvider>
    </>
  );
}

function renderProjectRoute(initial: string, children?: ReactNode) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[initial]}>
        <SidebarProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ShellLike>{children}</ShellLike>} />
          </Routes>
        </SidebarProvider>
      </MemoryRouter>
    </TooltipProvider>,
  );
}

const section = () => screen.getByTestId('section');
const search = () => new URLSearchParams(screen.getByTestId('search').textContent ?? '');

describe('project section navigation', () => {
  it('starts on the section the URL names', () => {
    renderProjectRoute('/projects/p1?tab=articles');
    // Precondition for the tests below: the probe is live and reads 'articles',
    // so a later 'extraction' cannot be a coincidence of an empty render.
    expect(section()).toHaveTextContent('articles');
  });

  it('a section click changes the section ProjectContext reports', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
  });

  it('G then E reaches Extraction', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.keyboard('ge');
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    expect(search().get('tab')).toBe('extraction');
  });

  it('G then F reaches Search, and G then S still opens the switcher', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.keyboard('gf');
    expect(await screen.findByTestId('section')).toHaveTextContent('protocol');
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('protocolTab')).toBe('search');
    expect(openSwitcher).not.toHaveBeenCalled();

    await userEvent.keyboard('gs');
    expect(openSwitcher).toHaveBeenCalledTimes(1);
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('protocolTab')).toBe('search');
  });

  it('a cold deep link keeps tab and section', () => {
    renderProjectRoute('/projects/p1?tab=protocol&section=eligibility');
    expect(section()).toHaveTextContent('protocol');
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
  });

  it('Back restores the previous section', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    await userEvent.click(screen.getByRole('button', {name: 'back'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('articles');
    expect(search().get('tab')).toBe('articles');
  });

  it('owner params survive the provider', () => {
    renderProjectRoute(
      '/projects/p1?tab=screening&screeningTab=full_text&status=to_screen&articleId=a1',
      <OwnerProbe />,
    );
    expect(section()).toHaveTextContent('screening');
    expect(screen.getByTestId('owners')).toHaveTextContent(
      'screeningTab=full_text|status=to_screen|articleId=a1',
    );
  });

  it('a redirecting child is not clobbered', () => {
    renderProjectRoute('/projects/p1?tab=articles', <RedirectChild />);
    expect(search().get('tab')).toBe('extraction');
    expect(section()).toHaveTextContent('extraction');
  });

  it('the ProjectSettings legacy redirect is not clobbered', () => {
    renderProjectRoute(
      '/projects/p1?tab=settings&section=review-question',
      <ProjectSettings projectId="p1" />,
    );
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
    expect(section()).toHaveTextContent('protocol');
  });

  it('AppShell does not import ProjectContext', () => {
    expect(appShellSource).toMatch(/from\s+['"]@\/hooks\/useShellLocation['"]/);
    expect(appShellSource).not.toMatch(/from\s+['"][^'"]*ProjectContext['"]/);
  });
});
