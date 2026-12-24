/**
 * Which elements are behind "More details": the waiting ones of the saved review type that are empty.
 * Decided when the view opens, and again only when the read's list of waiting elements changes, never
 * by typing or by another save. Moving a field remounts it, so the element that holds the focus at
 * that moment is told apart, by the focus and blur events of its block.
 */
import {useState, type FocusEvent} from 'react';

import {emptyColumns, type ColumnId} from '@/lib/protocol/criteria';
import type {ProtocolDocument, ProtocolRead} from '@/lib/protocol/fields';
import {waitingSlots} from '@/lib/protocol/frames';

export function useTuckedColumns(
  read: ProtocolRead,
  /** The document that says which waiting elements are empty. */
  documentNow: () => ProtocolDocument,
  /** Whether the focused element is behind "More details" after a change, given where it was before. */
  focusedStaysTucked: (wasTucked: boolean) => boolean,
) {
  const waiting = waitingSlots(read).join(',');
  const empty = () => new Set(emptyColumns(documentNow(), waitingSlots(read)));
  const [held, setHeld] = useState<ColumnId | null>(null);
  const [placed, setPlaced] = useState(() => {
    const tucked = empty();
    return {waiting, tucked, anyWaits: tucked.size > 0};
  });
  // Adjusted while rendering: no frame may draw the focused element anywhere else.
  if (placed.waiting !== waiting) {
    const tucked = empty();
    if (held) {
      if (focusedStaysTucked(placed.tucked.has(held))) tucked.add(held);
      else tucked.delete(held);
    }
    setPlaced({waiting, tucked, anyWaits: tucked.size > 0});
  }
  return {
    tucked: placed.tucked as ReadonlySet<ColumnId>,
    /** Some element waited when the list was last decided. */
    anyWaits: placed.anyWaits,
    /** Decided again from what is there now, for "More details" closed by hand. */
    retuck: () => setPlaced({...placed, tucked: empty()}),
    /** For the block of one element. */
    holds: (id: ColumnId) => ({
      onFocus: () => setHeld(id),
      onBlur: (event: FocusEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setHeld((now) => (now === id ? null : now));
      },
    }),
  };
}
