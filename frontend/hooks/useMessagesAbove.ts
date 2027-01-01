/**
 * Messages (`ui/sonner.tsx`) stand above the bar of `ref`, never over it. The bar on the screen sets how far its
 * top is from the bottom of the window; one in a view that is kept but hidden has no height, and sets nothing.
 */
import {useEffect, type RefObject} from 'react';

const HEIGHT = '--message-floor';

/** The bar that set it last: a hidden one does not take away what the one on screen says. */
let holder: HTMLElement | null = null;

export function useMessagesAbove(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const {style} = document.documentElement;
    const letGo = () => {
      if (holder !== element) return;
      holder = null;
      style.removeProperty(HEIGHT);
    };
    const observer = new ResizeObserver(() => {
      const {top, height} = element.getBoundingClientRect();
      if (height === 0) {
        letGo();
        return;
      }
      holder = element;
      style.setProperty(HEIGHT, `${window.innerHeight - top}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      letGo();
    };
  }, [ref]);
}
