/**
 * The shell's top bar: hamburger + breadcrumb (left),
 * SectionViewSwitcher (after it), page actions then NotificationCenter (right).
 *
 * `isProjectPage` used to be read from `window.location`, which never
 * re-rendered on client navigation. That survived only because `/` and
 * `/projects/:id` were separate route trees that remounted the bar; inside
 * AppShell the bar no longer remounts, so the read is now `useShellLocation()`
 * (ledger 2026-09-07T14:33Z — not optional).
 *
 * HeaderShell is kept verbatim: `h-12`, sticky, frosted, `z-header`, and the
 * `@container/headerbar` declaration that every fold of the bar keys off:
 * 800, 740 and 600px are 50, 46.25 and 37.5rem of it.
 */

import React from 'react';
import {Menu} from 'lucide-react';
import {IconButton} from '@/components/patterns/IconButton';
import {useSidebar} from '@/contexts/SidebarContext';
import {useHeaderActions, useHeaderBack, usePanelToggle, useSidePanelDocked} from '@/contexts/HeaderActionsContext';
import {HeaderShell} from '@/components/layout/HeaderShell';
import {PIN_ROOM} from '@/components/layout/pinRoom';
import {useScrolled} from '@/components/layout/useScrolled';
import {NotificationCenter} from './NotificationCenter';
import {AppBreadcrumb} from './Breadcrumb';
import type {TopbarProps} from '@/types/navigation';
import {t} from '@/lib/copy';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {getSectionViews, hasWideViews} from '@/components/layout/sectionViews';
import {useShellLocation} from '@/hooks/useShellLocation';
import {cn} from '@/lib/utils';

/** The hamburger and the whole word "Screening", which the bar holds from 496 also on touch. */
const WIDE_START = 'shrink-0 -mr-1 @[31rem]/headerbar:mr-0 @[31rem]/headerbar:w-[8.5rem] @[50rem]/headerbar:w-36';

/**
 * The left slot's width beside views, so that they start at a fixed place: it
 * depends on the window, the bar and the sidebar, never on a text or the active
 * view, except on a phone (`narrowStart`). `usual` may shrink when Save appears on a full row; its window variants
 * are stacked on the container ones, so they win.
 * `wide` (Screening) never shrinks: only some of its views have a panel toggle,
 * so shrinking would slide the tabs. It follows the bar alone, which a docked
 * panel narrows in any window.
 * Below 600 (496 for `wide`) the slot is `narrowStart`.
 */
const VIEWS_START = {
  usual: {
    open: 'shrink-[99999] @[37.5rem]/headerbar:w-48 @[37.5rem]/headerbar:min-w-24 @[37.5rem]/headerbar:shrink min-[50rem]:@[37.5rem]/headerbar:w-72 lg:@[37.5rem]/headerbar:w-48',
    closed: 'shrink-[99999] @[37.5rem]/headerbar:w-48 @[37.5rem]/headerbar:min-w-24 @[37.5rem]/headerbar:shrink min-[50rem]:@[37.5rem]/headerbar:w-72 xl:@[37.5rem]/headerbar:w-80',
  },
  wide: {
    open: `${WIDE_START} @[62.5rem]/headerbar:w-48`,
    closed: `${WIDE_START} @[64rem]/headerbar:w-64`,
  },
};

/**
 * The same slot on a phone. Screening's views have a count and Setup beside them: its crumb is only
 * read out, and the slot holds the menu button, and the way back's icon when there is one, with no
 * pixel to spare at 390 on touch. The others are as wide as the section's name, and give way before
 * the switch does, down to the 36% that a short name gets too.
 */
function narrowStart(section: string, hasBack: boolean): string {
  if (hasWideViews(section)) return hasBack ? 'w-[4.875rem] gap-0 @[31rem]/headerbar:gap-2' : 'w-auto';
  return 'min-w-[36%]';
}

export const Topbar: React.FC<TopbarProps> = ({className}) => {
  const scrolled = useScrolled();
  const {sidebarCollapsed, toggleMobile} = useSidebar();
  // Read directly here, not off a prop from a memoized ancestor — the
  // documented React Compiler hazard for a subscription like this one.
  const headerActions = useHeaderActions();
  const panelToggle = usePanelToggle();
  const panelDocked = useSidePanelDocked();
  const section = useShellLocation().activeSection ?? '';
  const hasBack = useHeaderBack() !== null;
  const hasViews = getSectionViews(section).length > 0;

  return (
    <HeaderShell lifted={scrolled} className={className}>
      {/* Left — hamburger + breadcrumb. With the sidebar closed the shell's pinned toggle is over
          this corner, so the slot leaves room, in step with the sidebar. */}
      <div
        className={cn(
          'flex items-center gap-2 transition-[padding] duration-200 ease-out motion-reduce:transition-none',
          hasViews
            ? [narrowStart(section, hasBack), VIEWS_START[hasWideViews(section) ? 'wide' : 'usual'][sidebarCollapsed ? 'closed' : 'open']]
            : 'min-w-0 flex-1',
          sidebarCollapsed && PIN_ROOM.headerLeft,
        )}
      >
        <IconButton
          label={t('navigation', 'ariaOpenMenu')}
          onClick={toggleMobile}
          className="lg:hidden"
          data-sidebar-control=""
          icon={<Menu strokeWidth={1.5} aria-hidden="true" />}
        />
        <AppBreadcrumb />
      </div>

      <SectionViewSwitcher />

      {/* Right — whatever the current page slots in, then notifications. The page's panel
          toggle is not here: the shell pins it over the bar's corner, so this slot leaves room,
          unless a docked side panel lies under it.
          Always as wide as its content. */}
      <div
        className={cn(
          'ml-auto flex shrink-0 items-center justify-end gap-1.5',
          panelToggle !== null && !panelDocked && PIN_ROOM.headerRight,
        )}
      >
        {headerActions}
        <NotificationCenter />
      </div>
    </HeaderShell>
  );
};
