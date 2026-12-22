/**
 * The shell's top bar: panel toggle / hamburger + breadcrumb (left),
 * SectionViewSwitcher (centre), NotificationCenter (right).
 *
 * `isProjectPage` used to be read from `window.location`, which never
 * re-rendered on client navigation. That survived only because `/` and
 * `/projects/:id` were separate route trees that remounted the bar; inside
 * AppShell the bar no longer remounts, so the read is now `useShellLocation()`
 * (ledger 2026-09-07T14:33Z — not optional).
 *
 * HeaderShell is kept verbatim: `h-12`, sticky, frosted, `z-header`, and the
 * `@container/headerbar` declaration that the breadcrumb's info button and
 * both SectionViewSwitcher tiers key off.
 */

import React from 'react';
import {Menu} from 'lucide-react';
import {IconButton} from '@/components/patterns/IconButton';
import {useUserProfile} from '@/hooks/useNavigation';
import {useSidebar} from '@/contexts/SidebarContext';
import {useHeaderActions} from '@/contexts/HeaderActionsContext';
import {HeaderShell} from '@/components/layout/HeaderShell';
import {PanelToggleButton} from '@/components/layout/PanelToggleButton';
import {useScrolled} from '@/components/layout/useScrolled';
import {NotificationCenter} from './NotificationCenter';
import {AppBreadcrumb} from './Breadcrumb';
import type {TopbarProps} from '@/types/navigation';
import {t} from '@/lib/copy';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';

export const Topbar: React.FC<TopbarProps> = ({className}) => {
  const {isLoading} = useUserProfile();
  const scrolled = useScrolled();
  const {sidebarCollapsed, toggleSidebar, toggleMobile} = useSidebar();
  // Read directly here, not off a prop from a memoized ancestor — the
  // documented React Compiler hazard for a subscription like this one.
  const headerActions = useHeaderActions();

  // Loading state: skeleton with final content dimensions to avoid layout
  // shift. Routed through HeaderShell so it shares the exact final chrome.
  if (isLoading) {
    return (
      <HeaderShell className={className}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="h-5 w-5 shrink-0 animate-pulse rounded bg-muted" />
          <div className="h-[13px] w-28 shrink-0 animate-pulse rounded bg-muted" />
        </div>
        {/* The slot belongs to the PAGE, not to the profile query this branch
            waits on. Dropping it here unmounted the current page's action
            (e.g. the Articles panel toggle) and popped it back on load —
            the very layout shift this skeleton exists to avoid. */}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          {headerActions}
        </div>
      </HeaderShell>
    );
  }

  return (
    <HeaderShell lifted={scrolled} className={className}>
      {/* Left — toggles + breadcrumb (min-w-0 so the crumbs can truncate). On a compact bar it
          keeps room for the menu button and the current section's name: the view switcher
          beside it is what yields, never the page name. */}
      <div className="flex min-w-[11rem] flex-1 items-center gap-2 @[34rem]/headerbar:min-w-0">
        <IconButton
          label={t('navigation', 'ariaOpenMenu')}
          onClick={toggleMobile}
          className="lg:hidden"
          icon={<Menu strokeWidth={1.5} aria-hidden="true" />}
        />
        <span className="hidden lg:flex">
          <PanelToggleButton
            side="left"
            pressed={!sidebarCollapsed}
            onToggle={toggleSidebar}
            ariaLabel={t('layout', 'sidebarToggleAriaLabel')}
            shortcut={['mod', 'B']}
          />
        </span>
        <AppBreadcrumb />
      </div>

      {/* Centre — view switcher (yields width so the crumbs can truncate) */}
      <div className="flex min-w-0 shrink items-center justify-center @[34rem]/headerbar:shrink-0">
        <SectionViewSwitcher />
      </div>

      {/* Right — notifications, then whatever the current page slots in
          (e.g. the Articles panel toggle) immediately to their right. */}
      {/* Below 48rem the right slot is only as wide as its content, so the left slot
          (the breadcrumb) gets all the room; the equal split is for centring the switcher. */}
      <div className="flex min-w-0 shrink-0 items-center justify-end gap-1.5 @[48rem]/headerbar:flex-1">
        <NotificationCenter />
        {headerActions}
      </div>
    </HeaderShell>
  );
};
