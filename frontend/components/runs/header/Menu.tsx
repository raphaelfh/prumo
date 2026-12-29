import type { ReactNode, RefObject } from 'react';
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
  /** The trigger, for a dialog opened from an item: the item is gone when it closes. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
}

export function Menu({ children, attention, triggerRef }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger ref={triggerRef} asChild>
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
