/**
 * The shell's top bar: hamburger + breadcrumb (left),
 * SectionViewSwitcher (centre), page actions then NotificationCenter (right).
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
import {useSidebar} from '@/contexts/SidebarContext';
import {useHeaderActions, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {HeaderShell} from '@/components/layout/HeaderShell';
import {PIN_ROOM} from '@/components/layout/pinRoom';
import {useScrolled} from '@/components/layout/useScrolled';
import {NotificationCenter} from './NotificationCenter';
import {AppBreadcrumb} from './Breadcrumb';
import type {TopbarProps} from '@/types/navigation';
import {t} from '@/lib/copy';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {cn} from '@/lib/utils';

export const Topbar: React.FC<TopbarProps> = ({className}) => {
  const scrolled = useScrolled();
  const {sidebarCollapsed, toggleMobile} = useSidebar();
  // Read directly here, not off a prop from a memoized ancestor — the
  // documented React Compiler hazard for a subscription like this one.
  const headerActions = useHeaderActions();
  const panelToggle = usePanelToggle();

  return (
    <HeaderShell lifted={scrolled} className={className}>
      {/* Left — hamburger + breadcrumb (min-w-0 so the crumbs can truncate). On a compact bar the
          view name beside it wins the room: it is the more specific label, so the crumb yields.
          With the sidebar closed the shell's pinned toggle is over this corner, so the slot
          leaves room, in step with the sidebar. */}
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 transition-[padding] duration-200 ease-out motion-reduce:transition-none',
          sidebarCollapsed && PIN_ROOM.headerLeft,
        )}
      >
        <IconButton
          label={t('navigation', 'ariaOpenMenu')}
          onClick={toggleMobile}
          className="lg:hidden"
          icon={<Menu strokeWidth={1.5} aria-hidden="true" />}
        />
        <AppBreadcrumb />
      </div>

      {/* Centre — view switcher (yields width so the crumbs can truncate) */}
      <div className="flex shrink-0 items-center justify-center">
        <SectionViewSwitcher />
      </div>

      {/* Right — whatever the current page slots in, then notifications. The page's panel
          toggle is not here: the shell pins it over the bar's corner, so this slot leaves room. */}
      {/* Below 48rem the right slot is only as wide as its content, so the left slot
          (the breadcrumb) gets all the room; the equal split is for centring the switcher. */}
      <div
        className={cn(
          'flex min-w-0 shrink-0 items-center justify-end gap-1.5 @[48rem]/headerbar:flex-1',
          panelToggle !== null && PIN_ROOM.headerRight,
        )}
      >
        {headerActions}
        <NotificationCenter />
      </div>
    </HeaderShell>
  );
};
