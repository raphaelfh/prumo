/**
 * A button that goes with what it did: the focus follows its word to the row that has it then
 * (`data-word`), or to `fallback` where no row does.
 */
import {useLayoutEffect, useRef, type RefObject} from 'react';

export function useFocusFollows(boxRef: RefObject<HTMLElement | null>, fallback: () => void) {
  const pressed = useRef<{button: Element; word?: string} | null>(null);
  useLayoutEffect(() => {
    const was = pressed.current;
    if (!was || was.button.isConnected) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    const row = [...(boxRef.current?.querySelectorAll('[data-word]') ?? [])].find(
      (one) => one.getAttribute('data-word') === was.word,
    );
    const next = row?.querySelector('button');
    if (next) next.focus();
    else fallback();
  });
  return (act: () => void, word?: string) => () => {
    pressed.current = document.activeElement && {button: document.activeElement, word};
    act();
  };
}
