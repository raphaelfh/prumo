/**
 * Which elements are behind "More details": the waiting ones of the saved review type that are empty.
 * Decided when the view opens, and again only when the read's list of waiting elements changes, never
 * by typing or by another save. Moving a field remounts it, so the element that holds the focus at
 * that moment stays: the block that last took the focus is remembered, and after the commit the
 * document is asked whether the focus is still in it. No blur is read: a removed control sends none,
 * and a window that loses the focus sends one while its control keeps it.
 */
import {useLayoutEffect, useState, type FocusEvent} from 'react';

import {emptyColumns, type ColumnId} from '@/lib/protocol/criteria';
import type {ProtocolDocument, ProtocolRead} from '@/lib/protocol/fields';
import {waitingSlots} from '@/lib/protocol/frames';

interface Hold {
  id: ColumnId;
  block: Element;
}

export function useTuckedColumns(
  read: ProtocolRead,
  /** The document that says which waiting elements are empty: the form's, so typed text is never tucked away. */
  documentNow: () => ProtocolDocument,
  /** Whether the focused element is behind "More details" after a change, given where it was before. */
  focusedStaysTucked: (wasTucked: boolean) => boolean,
) {
  const waiting = waitingSlots(read).join(',');
  const empty = () => new Set(emptyColumns(documentNow(), waitingSlots(read)));
  const [held, setHeld] = useState<Hold | null>(null);
  const [placed, setPlaced] = useState(() => {
    const tucked = empty();
    return {waiting, tucked, anyWaits: tucked.size > 0, reliedOn: null as Hold | null};
  });
  const decide = (hold: Hold | null) => {
    const tucked = empty();
    if (hold) {
      if (focusedStaysTucked(placed.tucked.has(hold.id))) tucked.add(hold.id);
      else tucked.delete(hold.id);
    }
    setPlaced({waiting, tucked, anyWaits: tucked.size > 0, reliedOn: hold});
  };
  // Adjusted while rendering: no frame may draw the focused element anywhere else.
  if (placed.waiting !== waiting) decide(held);
  // The hold that decision relied on may be old: then it is decided again, before the paint.
  useLayoutEffect(() => {
    const hold = placed.reliedOn;
    if (!hold || hold.block.contains(document.activeElement)) return;
    // A microtask, still before the paint: no state is set synchronously in an effect.
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      setHeld((now) => (now === hold ? null : now));
      decide(null);
    });
    return () => {
      current = false;
    };
  }, [placed]);
  return {
    tucked: placed.tucked as ReadonlySet<ColumnId>,
    /** Some element waited when the list was last decided. */
    anyWaits: placed.anyWaits,
    /** Decided again from what is there now, for "More details" closed by hand. */
    retuck: () => setPlaced({...placed, tucked: empty(), reliedOn: null}),
    /** For the block of one element. */
    holds: (id: ColumnId) => ({
      onFocus: ({currentTarget: block}: FocusEvent) =>
        setHeld((now) => (now?.id === id && now.block === block ? now : {id, block})),
    }),
  };
}
