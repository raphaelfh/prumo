import { type ReactNode, useState } from 'react';
import { SidebarProvider, useSidebar } from '@/contexts/SidebarContext';
import { ProjectSidebar } from '@/components/layout/ProjectSidebar';
import { CONTENT_ID, SkipToContent } from '@/components/layout/SkipToContent';
import { MobileSidebar } from '@/components/layout/MobileSidebar';
import { useKeyboardShortcuts, type Binding } from '@/hooks/useKeyboardShortcuts';
import type { SidebarTabId } from '@/components/layout/sidebarConfig';

interface RunWorkspaceShellProps {
  projectId: string;
  activeTab: SidebarTabId;
  children: ReactNode;
}

function ShellInner({ projectId, activeTab, children }: RunWorkspaceShellProps) {
  const { toggleSidebar, mobileOpen, setMobileOpen } = useSidebar();
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Focus shell only wires ⌘B (sidebar). G-nav is out of scope here so the
  // sidebar nav items navigate OUT of focus mode to the project tab.
  const bindings: Binding[] = [{ type: 'chord', key: 'b', mod: true, handler: toggleSidebar }];
  useKeyboardShortcuts({ bindings, enabled: true });

  return (
    <div className="relative flex h-dvh flex-col overflow-clip bg-background">
      <SkipToContent />
      <div className="flex flex-1 overflow-hidden">
        {/* projectName is intentionally omitted: ProjectSidebar is unmounted
            while collapsed (the focus default), and SidebarHeader fetches the
            project list itself for the switcher when expanded. Fetching it here
            would be wasted work in the common collapsed case. */}
        <ProjectSidebar
          projectId={projectId}
          activeTab={activeTab}
          switcherOpen={switcherOpen}
          onSwitcherOpenChange={setSwitcherOpen}
        />
        {/* Below `lg` the ProjectSidebar is display:none; this overlay is how
            phone/tablet users in focus mode reach project navigation. Opened by
            the RunHeader.MobileNav hamburger via shared SidebarContext state. */}
        <MobileSidebar
          open={mobileOpen}
          onOpenChange={setMobileOpen}
          projectId={projectId}
          activeTab={activeTab}
        />
        <main id={CONTENT_ID} className="flex min-w-0 flex-1 flex-col overflow-hidden focus:outline-hidden">{children}</main>
      </div>
    </div>
  );
}

/**
 * Wraps a full-screen run page (per-article extraction / QA) in the real app
 * navigation sidebar, collapsed by default for focus. The page's RunHeader is
 * the bar (no Topbar). ⌘B and the RunHeader.SidebarToggle both drive the same
 * collapse state via SidebarContext.
 *
 * `persist={false}` makes the collapse view-scoped: it reliably starts
 * collapsed regardless of the user's saved project-view preference, and
 * toggling it open here never overwrites that baseline (it restores on leave).
 * Without this, a saved `collapsed=false` baseline would defeat
 * `defaultCollapsed`. See
 * docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-21-sidebar-sota-polish-design.md §3.
 */
export function RunWorkspaceShell({ projectId, activeTab, children }: RunWorkspaceShellProps) {
  return (
    <SidebarProvider defaultCollapsed persist={false}>
      <ShellInner projectId={projectId} activeTab={activeTab}>
        {children}
      </ShellInner>
    </SidebarProvider>
  );
}
