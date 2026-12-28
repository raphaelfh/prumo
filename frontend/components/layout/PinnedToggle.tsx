/**
 * A toggle drawn by the shell at a fixed place: one of the window's top
 * corners, over the 48px row, outside every header. The same node stays on the
 * same pixel whether its side is open or closed. The rows under it leave room
 * (`PIN_ROOM`).
 */
import type {MouseEvent, ReactNode, Ref} from 'react';

import {usePanelToggle} from '@/contexts/HeaderActionsContext';
import {cn} from '@/lib/utils';

interface PinnedToggleProps {
  side: 'left' | 'right';
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

// A mouse press on the left toggle leaves focus where it is.
const keepFocus = (event: MouseEvent) => event.preventDefault();

export function PinnedToggle({side, ref, children}: PinnedToggleProps) {
  return (
    <div
      ref={ref}
      role="presentation"
      data-testid={`pinned-toggle-${side}`}
      // Where the breadcrumb finds the control to hand focus to.
      data-sidebar-control={side === 'left' ? '' : undefined}
      onMouseDown={side === 'left' ? keepFocus : undefined}
      className={cn(
        'absolute top-0 h-12 items-center print:hidden z-[calc(var(--z-header)+1)]',
        side === 'left' ? 'left-3 hidden lg:flex' : 'right-3 flex',
      )}
    >
      {children}
    </div>
  );
}

/** The current page's panel toggle, pinned top right; nothing when it has none. */
export function PanelTogglePin() {
  const toggle = usePanelToggle();
  if (toggle === null) return null;
  return <PinnedToggle side="right">{toggle}</PinnedToggle>;
}
