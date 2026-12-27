/**
 * Sidebar nav item: icon + label + optional shortcut badge.
 * See docs/superpowers/design-system/sidebar-and-panels.md §4.
 *
 * `shortcut` is the letter pressed AFTER the `G` prefix. It is optional
 * because the workspace rail's Settings item has no `G`-sequence: `⌘,` is
 * bound app-wide by `useGlobalShortcuts`, and a chip here would advertise a
 * binding this component neither registers nor owns.
 */
import React from 'react';
import type {LucideIcon} from 'lucide-react';
import {ROW_BASE} from './sidebarRow';
import {SectionStatus} from '@/components/protocol/SectionStatus';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {useSingleKeys} from '@/lib/singleKeys';
import {cn} from '@/lib/utils';

interface SidebarNavItemProps {
  icon: LucideIcon;
  label: string;
  /** Letter pressed after `G`. Omit for an item with no sequence binding. */
  shortcut?: string;
  active: boolean;
  /** Needed fields still open: shown in the place of the shortcut. */
  left?: number;
  /** `left` is what remains to register, and says so. */
  toRegister?: boolean;
  onClick: () => void;
}

export const SidebarNavItem: React.FC<SidebarNavItemProps> = ({
  icon: Icon,
  label,
  shortcut,
  active,
  left,
  toRegister,
  onClick,
}) => {
  const singleKeys = useSingleKeys();
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      aria-keyshortcuts={singleKeys && shortcut !== undefined ? `G ${shortcut}` : undefined}
      onClick={onClick}
      className={cn(
        ROW_BASE,
        'h-7 w-full justify-start gap-2.5 px-2.5 transition-colors duration-75 group',
        active
          ? 'bg-muted text-foreground font-medium'
          : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-foreground' : 'group-hover:text-foreground/80')} strokeWidth={1.5} />
      <span className="text-[13px] flex-1 text-left truncate">{label}</span>
      {left !== undefined && <SectionStatus left={left} toRegister={toRegister} />}
      {left === undefined && shortcut !== undefined && (
        <KbdBadge
          keys={['G', shortcut]}
          variant="sequence"
          // Out of the row until it shows: an invisible badge still takes the label's width.
          className="hidden group-hover:inline-flex group-focus-visible:inline-flex"
        />
      )}
    </button>
  );
};
