/**
 * A labelled group of nav items, shared by the rail and the drawer. Its row looks like an
 * item's, icon first, with a chevron at the end; it opens and closes the group and goes
 * nowhere: only the children navigate, hung on a hairline under the icon. Closed with the
 * open page inside, it still shows where the person is: the row takes the active look.
 */
import React, {useId} from 'react';
import type {LucideIcon} from 'lucide-react';
import {ChevronDown} from 'lucide-react';

import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {cn} from '@/lib/utils';
import {useSidebarNests} from '@/stores/sidebarNests';
import {ROW_BASE} from './sidebarRow';

interface SidebarNavNestProps {
  id: string;
  icon: LucideIcon;
  label: string;
  /** Whether one of the children is the open page. */
  active: boolean;
  children: React.ReactNode;
}

export const SidebarNavNest: React.FC<SidebarNavNestProps> = ({id, icon: Icon, label, active, children}) => {
  const labelId = useId();
  const open = !useSidebarNests((state) => state.closed.includes(id));
  const toggle = useSidebarNests((state) => state.toggle);
  return (
    <Collapsible role="group" aria-labelledby={labelId} open={open} onOpenChange={() => toggle(id)}>
      <CollapsibleTrigger
        className={cn(
          ROW_BASE,
          'h-7 w-full justify-start gap-2.5 px-2.5 transition-colors duration-75 hover:bg-muted/50 hover:text-foreground',
          active && !open ? 'bg-muted text-foreground' : 'text-muted-foreground',
        )}
      >
        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <span id={labelId} className="min-w-0 flex-1 truncate text-left text-[13px]">
          {label}
        </span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none', !open && '-rotate-90')}
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-[18px] border-l border-border pl-1.5 space-y-0.5">{children}</CollapsibleContent>
    </Collapsible>
  );
};
