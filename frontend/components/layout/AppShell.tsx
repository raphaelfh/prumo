/**
 * The one authenticated shell: sidebar + mobile drawer + Topbar around every
 * shell route (`/`, `/projects/:projectId`, `/settings`). The sidebar runs the
 * full height; the header sits in the content column, beside `<main>`.
 * The sidebar toggle is pinned over the top-left corner, drawn once here. A
 * page's right panel (`SidePanel`) goes into the slot after that column.
 *
 * The frame never scrolls, only what is inside it. `h-dvh`, not `h-screen`:
 * on a tablet `100vh` counts the browser bar, and the page scrolled by it.
 * `overflow-clip`, not `overflow-hidden`: a hidden box still scrolls when
 * focus or a soft keyboard asks it to, and then stays there. On paper nothing
 * scrolls: there the frame grows with the page (`print:`), without the sidebar.
 *
 * It derives everything from the URL and deliberately does NOT consume
 * ProjectContext — ProjectProvider stays wrapping ProjectView alone
 * (spec §3.1). It owns `switcherOpen` so `G S` no
 * longer closes over state that only exists inside a project route (ledger
 * discrepancy D).
 *
 * `data-project-id` renders the derivation so route tests can assert their
 * precondition rather than inferring it from absent markup.
 */
import React, {useLayoutEffect, useRef, useState} from 'react';
import {Outlet} from 'react-router';
import {Topbar} from '@/components/navigation';
import {ProjectSidebar} from './ProjectSidebar';
import {MobileSidebar} from './MobileSidebar';
import {PanelToggleButton} from './PanelToggleButton';
import {PanelTogglePin, PinnedToggle} from './PinnedToggle';
import {SidePanelSlot} from './SidePanel';
import {CONTENT_ID, SkipToContent} from './SkipToContent';
import {useSidebar} from '@/contexts/SidebarContext';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {t} from '@/lib/copy';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';

export const AppShell: React.FC = () => {
  const {projectId, activeSection} = useShellLocation();
  const {sidebarCollapsed, toggleSidebar, mobileOpen, setMobileOpen} = useSidebar();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const {data: projects} = useProjectsQuery();
  const leftPin = useRef<HTMLDivElement>(null);

  // Closing the sidebar with focus inside it hands focus to the toggle. Its
  // content is still in the DOM here: ResizablePanel keeps it while it closes.
  useLayoutEffect(() => {
    if (!sidebarCollapsed) return;
    if (document.getElementById('sidebar')?.contains(document.activeElement)) {
      leftPin.current?.querySelector('button')?.focus();
    }
  }, [sidebarCollapsed]);

  useNavigationShortcuts({
    projectId,
    onToggleSidebar: toggleSidebar,
    onOpenProjectSwitcher: () => setSwitcherOpen(true),
  });

  // The project name comes from the shared list cache, not ProjectContext, and
  // not a second read: the switcher mounts the same query.
  const projectName = projectId === null
    ? undefined
    : projects?.find((project) => project.id === projectId)?.name;

  return (
    <HeaderActionsProvider>
      <div
        data-testid="app-shell"
        data-project-id={projectId ?? ''}
        data-rail={sidebarCollapsed ? 'hidden' : 'shown'}
        className="group/shell relative flex h-dvh overflow-clip bg-background print:h-auto print:overflow-visible"
      >
        <SkipToContent />
        {/* Here, so Tab goes toggle, sidebar, header, panel toggle, page. */}
        <PinnedToggle side="left" ref={leftPin}>
          <PanelToggleButton
            side="left"
            pressed={!sidebarCollapsed}
            onToggle={toggleSidebar}
            ariaLabel={t('layout', 'sidebarToggleAriaLabel')}
            shortcut={['mod', 'B']}
          />
        </PinnedToggle>

        <MobileSidebar
          open={mobileOpen}
          onOpenChange={setMobileOpen}
          projectId={projectId}
          activeTab={activeSection ?? ''}
          projectName={projectName}
        />

        <ProjectSidebar
          projectId={projectId}
          activeTab={activeSection ?? ''}
          projectName={projectName}
          switcherOpen={switcherOpen}
          onSwitcherOpenChange={setSwitcherOpen}
          pinnedToggle
        />

        {/* No `relative` here: the pinned toggle is placed against the shell root. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar className="h-12 shrink-0" />
          <PanelTogglePin />
          <main
            id={CONTENT_ID}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden focus:outline-hidden print:overflow-visible"
          >
            <Outlet />
          </main>
        </div>
        <SidePanelSlot />
      </div>
    </HeaderActionsProvider>
  );
};
