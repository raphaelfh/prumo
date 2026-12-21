import { Children, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { IconButton } from '@/components/patterns/IconButton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/copy';

interface MenuProps {
  children: ReactNode;
  /** A dot on the kebab: something inside it (unread notifications) wants attention. */
  attention?: boolean;
}

export function Menu({ children, attention }: MenuProps) {
  // Conditional MenuItems collapse to `false`/`null` when their gate is off
  // (e.g. extraction with no comparison + cannot reopen). An always-mounted
  // trigger over an empty content set is a dead affordance — the kebab opened
  // to nothing. Children.toArray drops booleans/null, so when nothing survives
  // we render no trigger at all rather than an empty dropdown.
  if (Children.toArray(children).length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('runs', 'more')}
          icon={
            <>
              <MoreHorizontal strokeWidth={1.5} aria-hidden="true" />
              {attention && (
                <span data-testid="kebab-attention" className="pointer-events-none absolute right-1 top-1 size-2 rounded-full bg-info ring-2 ring-background" aria-hidden="true" />
              )}
            </>
          }
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface MenuItemProps {
  onSelect: () => void;
  children: ReactNode;
}

export function MenuItem({ onSelect, children }: MenuItemProps) {
  return (
    <DropdownMenuItem onSelect={() => onSelect()}>
      {children}
    </DropdownMenuItem>
  );
}
