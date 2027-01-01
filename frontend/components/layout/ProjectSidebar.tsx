/**
 * The app sidebar: one ResizablePanel, two states.
 *
 * - project open  → project switcher header + today's project sections
 * - no project    → brand header + a WORKSPACE section
 *
 * Both states keep SidebarFooter, which is what makes the account menu, theme
 * toggle and feedback button reachable from the hub (spec §4).
 *
 * The two states' item lists come from `deriveSidebarNav`, shared with
 * MobileSidebar — this file owns chrome, not branching.
 *
 * Navigation writes the URL rather than calling a prop-drilled `onTabChange`;
 * ProjectContext derives `activeTab` from the same URL through
 * `resolveProjectSection`, so it follows without change (spec §3.2, asserted in
 * `frontend/test/projectSectionNav.test.tsx`). `activeTab` stays a prop
 * because the full-screen run routes have no `?tab=` to derive it from.
 *
 * See docs/superpowers/design-system/sidebar-and-panels.md (§2 sizing:
 * 280 / 240 / 400 / 150).
 */
import React from 'react';
import {useLocation} from 'react-router';
import {ResizablePanel} from '@/components/ui/resizable-panel';
import {SidebarHeader} from './SidebarHeader';
import {SidebarBrandHeader} from './SidebarBrandHeader';
import {SidebarSection} from './SidebarSection';
import {SidebarNavItem} from './SidebarNavItem';
import {SidebarNavNest} from './SidebarNavNest';
import {SidebarFooter} from './SidebarFooter';
import {deriveSidebarNav, isNestEntry, type SidebarNavEntry} from './sidebarConfig';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useProtocolOutline} from '@/stores/protocolOutline';
import {isRegistrationEntry} from '@/components/protocol/outline';
import {useSidebar} from '@/contexts/SidebarContext';
import {cn} from '@/lib/utils';
import {t} from '@/lib/copy';

interface ProjectSidebarProps {
  /** Null on `/` and `/settings`: the sidebar renders its workspace state. */
  projectId: string | null;
  activeTab: string;
  projectName?: string;
  switcherOpen?: boolean;
  onSwitcherOpenChange?: (open: boolean) => void;
  className?: string;
  /** The shell pins its sidebar toggle over the header row, which leaves room for it. */
  pinnedToggle?: boolean;
}

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  projectId,
  activeTab,
  projectName,
  switcherOpen,
  onSwitcherOpenChange,
  className,
  pinnedToggle,
}) => {
  const {sidebarCollapsed, toggleSidebar} = useSidebar();
  const navigate = useGuardedNavigate();
  const {pathname, search} = useLocation();
  const outline = useProtocolOutline();
  const groups = deriveSidebarNav({projectId, activeTab, pathname, search, outline});

  return (
    <ResizablePanel
      id="sidebar"
      side="right"
      defaultWidth={280}
      minWidth={240}
      maxWidth={400}
      snapCollapseAt={150}
      collapsed={sidebarCollapsed}
      onCollapse={toggleSidebar}
      handleLabel={t('layout', 'sidebarResize')}
      tooltipLabel={t('layout', 'resizeHandleTooltip')}
      shortcut={['mod', 'B']}
      className={cn(
        'bg-sidebar border-r border-border/40 hidden lg:block print:hidden',
        className,
      )}
    >
      <div className="flex flex-col h-full">
        {projectId !== null ? (
          <SidebarHeader projectName={projectName} open={switcherOpen} onOpenChange={onSwitcherOpenChange} pinnedToggle={pinnedToggle} />
        ) : (
          <SidebarBrandHeader pinnedToggle={pinnedToggle} />
        )}
        <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
          {groups.map((group) => (
            <SidebarSection key={group.title} title={group.title}>
              {group.items.map((item) => {
                const renderItem = (entry: SidebarNavEntry) => (
                  <SidebarNavItem
                    key={entry.id}
                    icon={entry.icon}
                    label={entry.label}
                    shortcut={entry.shortcut}
                    active={entry.active}
                    left={entry.left}
                    toRegister={isRegistrationEntry(entry.id)}
                    onClick={() => navigate(entry.path, {state: entry.state})}
                  />
                );
                return isNestEntry(item) ? (
                  <SidebarNavNest key={item.id} id={item.id} icon={item.icon} label={item.label} active={item.children.some((child) => child.active)}>
                    {item.children.map(renderItem)}
                  </SidebarNavNest>
                ) : (
                  renderItem(item)
                );
              })}
            </SidebarSection>
          ))}
        </nav>
        <SidebarFooter />
      </div>
    </ResizablePanel>
  );
};
