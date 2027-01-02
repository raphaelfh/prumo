/**
 * A text control of the form setup while somebody types in it: a cell of the grid, a control of the details
 * pane, the box of a list of options. Leaving the control saves what it holds, and so does taking it off the
 * page: then no blur comes. What would take the text away meanwhile asks first: a reload, the end of the
 * session and, unless the control saves as it goes (`savedOnExit`), another page. A question on screen is not
 * a way of leaving the control.
 */
import {useEffect, useRef, type FocusEvent, type RefObject} from 'react';

import {useLeaveGuard} from '@/hooks/useLeaveGuard';

/** How a text leaves its control: `gone` when the control was taken off the page with the text in it. */
export type CommitVia = 'enter' | 'blur' | 'gone';

export function useTypedCell(
  typed: boolean,
  commit: (via: 'blur' | 'gone') => void,
  {savedOnExit = false}: {savedOnExit?: boolean} = {},
): {
  onBlur: (event: FocusEvent) => void;
  /** Call it before the control enters or gives up its text by itself: nothing is left to save. */
  settle: () => void;
} {
  const waits = useRef<typeof commit | null>(null);
  const given = useRef(false);
  useEffect(() => {
    waits.current = typed ? commit : null;
  });
  useEffect(
    () => () => {
      if (!given.current) waits.current?.('gone');
    },
    [],
  );
  useLeaveGuard(typed, () => false, {
    savesAsItGoes: savedOnExit,
    // *Leave without saving*: the page goes, and the text with it.
    confirmed: () => {
      given.current = true;
    },
  });
  const settle = () => {
    waits.current = null;
  };
  return {
    settle,
    onBlur: ({relatedTarget}) => {
      if (relatedTarget?.closest('[role="alertdialog"]')) return;
      settle();
      commit('blur');
    },
  };
}

/**
 * The box that adds to a list, with the buttons beside it: what waits in it is entered once the focus is on
 * none of them, so before anything else can act on the question.
 */
export function useAddBox(
  text: string,
  add: () => void,
): {
  onBlur: (event: FocusEvent) => void;
  /** What one of the buttons opens elsewhere on the page. */
  opened: RefObject<HTMLDivElement | null>;
} {
  const opened = useRef<HTMLDivElement>(null);
  const isTyped = text.trim() !== '';
  const {onBlur} = useTypedCell(isTyped, add);
  return {
    opened,
    onBlur: (event) => {
      const isBeside = [event.currentTarget, opened.current].some((part) => part?.contains(event.relatedTarget));
      if (isTyped && !isBeside) onBlur(event);
    },
  };
}
