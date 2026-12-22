/**
 * A labelled group of nav items, always open, shared by the rail and the
 * drawer. Its own row is plain text (no button, no hover, no state): only the
 * children navigate, indented under it.
 */
import React, {useId} from 'react';
import type {LucideIcon} from 'lucide-react';
import {cn} from '@/lib/utils';

interface SidebarNavNestProps {
  label: string;
  icon: LucideIcon;
  /** Row height: the rail and the drawer's touch rows differ. */
  rowClassName?: string;
  children: React.ReactNode;
}

export const SidebarNavNest: React.FC<SidebarNavNestProps> = ({label, icon: Icon, rowClassName = 'h-7', children}) => {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId}>
      <div className={cn('flex w-full items-center gap-2.5 px-2.5 text-muted-foreground/80', rowClassName)}>
        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <span id={labelId} className="text-[13px] text-left truncate text-muted-foreground">
          {label}
        </span>
      </div>
      <div className="pl-4 space-y-0.5">{children}</div>
    </div>
  );
};
