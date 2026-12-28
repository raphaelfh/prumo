/**
 * The words of the record that are selected now, for the menu over them. With a mouse they are read
 * when it is released, not while it drags. A touch browser selects with its own handles and says
 * only that the selection changed, so there each change is read.
 */
import {useEffect, useRef, useState} from 'react';

import {selectedWords, type SelectedWords} from '@/lib/screening/selectedWords';

export interface TextSelection extends SelectedWords {
  range: Range;
}

/** Around the menu itself: a press in it changes no selection. */
export const SELECTION_MENU = 'data-selection-menu';

const pointsOf = (selection: Selection | null) =>
  selection && ([selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] as const);

export function useTextSelection(isTouch: boolean) {
  const [selected, setSelected] = useState<TextSelection | null>(null);
  const isOpenRef = useRef(false);
  useEffect(() => {
    isOpenRef.current = selected !== null;
  }, [selected]);

  /** Whether any word of the record is selected. */
  const read = () => {
    const selection = getSelection();
    const range = selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
    const words = range && selectedWords(range);
    setSelected(words && range && {...words, range});
    return words !== null;
  };

  useEffect(() => {
    let press: 'none' | 'page' | 'menu' = 'none';
    let atPress = pointsOf(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onDown = ({target}: Event) => {
      press = target instanceof Element && target.closest(`[${SELECTION_MENU}]`) ? 'menu' : 'page';
      if (press === 'menu') return;
      atPress = pointsOf(getSelection());
      setSelected(null);
    };
    const onUp = () => {
      const was = press;
      press = 'none';
      if (was !== 'page') return;
      // The browser drops a selection that was pressed only after the release.
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = pointsOf(getSelection());
        if (now?.some((point, at) => point !== atPress?.[at])) read();
      });
    };
    const onChange = () => {
      // A browser may drop the selection when a row of the menu gets the focus.
      if (press !== 'none' || document.activeElement?.closest(`[${SELECTION_MENU}]`)) return;
      if (isTouch || isOpenRef.current) read();
    };
    document.addEventListener('pointerdown', onDown, {capture: true});
    document.addEventListener('pointerup', onUp, {capture: true});
    document.addEventListener('pointercancel', onUp, {capture: true});
    document.addEventListener('selectionchange', onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', onDown, {capture: true});
      document.removeEventListener('pointerup', onUp, {capture: true});
      document.removeEventListener('pointercancel', onUp, {capture: true});
      document.removeEventListener('selectionchange', onChange);
    };
  }, [isTouch]);

  return {selected, read, close: () => setSelected(null)};
}
