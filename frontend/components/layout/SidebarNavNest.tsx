/**
 * A labelled group of nav items, shared by the rail and the drawer. Its label
 * opens and closes it and goes nowhere: only the children navigate, hung on a
 * hairline under it. Closed with the open page inside, it still shows where the
 * person is: the label takes the active look.
 */
import React, {useId} from 'react';
import {ChevronDown} from 'lucide-react';

import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {cn} from '@/lib/utils';
import {useSidebarNests} from '@/stores/sidebarNests';
import {ROW_BASE} from './sidebarRow';

interface SidebarNavNestProps {
  id: string;
  label: string;
  /** Whether one of the children is the open page. */
  active: boolean;
  children: React.ReactNode;
}

export const SidebarNavNest: React.FC<SidebarNavNestProps> = ({id, label, active, children}) => {
  const labelId = useId();
  const open = !useSidebarNests((state) => state.closed.includes(id));
  const toggle = useSidebarNests((state) => state.toggle);
  return (
    <Collapsible role="group" aria-labelledby={labelId} open={open} onOpenChange={() => toggle(id)}>
      <CollapsibleTrigger
        className={cn(
          ROW_BASE,
          'h-7 w-full gap-1 px-2.5 text-[11px] transition-colors duration-75 hover:bg-muted/50 hover:text-foreground',
          active && !open ? 'bg-muted text-foreground' : 'text-muted-foreground',
        )}
      >
        <span id={labelId} className="min-w-0 truncate">
          {label}
        </span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none', !open && '-rotate-90')}
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-3 border-l border-border pl-1.5 space-y-0.5">{children}</CollapsibleContent>
    </Collapsible>
  );
};
