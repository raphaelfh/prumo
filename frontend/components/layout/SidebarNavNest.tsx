/**
 * A labelled group of nav items, always open, shared by the rail and the
 * drawer. Its label is small plain text (no icon, button, hover or state): only
 * the children navigate, hung on a hairline under it.
 */
import React, {useId} from 'react';

interface SidebarNavNestProps {
  label: string;
  children: React.ReactNode;
}

export const SidebarNavNest: React.FC<SidebarNavNestProps> = ({label, children}) => {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId}>
      <div className="px-2.5 pt-2 pb-1">
        <span id={labelId} className="block truncate text-[11px] font-medium text-muted-foreground select-none">
          {label}
        </span>
      </div>
      <div className="ml-3 border-l border-border/40 pl-1.5 space-y-0.5">{children}</div>
    </div>
  );
};
