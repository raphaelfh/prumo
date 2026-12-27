import {useState, type ReactNode} from 'react';

import {DropdownMenu} from '@/components/ui/dropdown-menu';

/** A menu of a view that is kept while hidden. Its list is drawn outside the view: it closes as the view is left. */
export function ViewMenu({visible, children}: {visible: boolean; children: ReactNode}) {
  const [open, setOpen] = useState(false);
  if (open && !visible) setOpen(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      {children}
    </DropdownMenu>
  );
}
