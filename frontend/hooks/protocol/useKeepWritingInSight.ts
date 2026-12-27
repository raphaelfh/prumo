/** The keyboard of a phone takes the lower half of the window: the box being written in stays in the pane it shortens. */
import {useEffect, type RefObject} from 'react';

import {scrollIntoPane} from '@/lib/runs/paneScroll';

export function useKeepWritingInSight(pane: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    let last = 0;
    const observer = new ResizeObserver(([{contentRect}]) => {
      const shorter = contentRect.height < last;
      last = contentRect.height;
      const active = document.activeElement;
      if (!shorter || !element.contains(active) || !active?.matches('input, textarea')) return;
      // A term is added by the buttons under its box: they come with it.
      scrollIntoPane(active.closest<HTMLElement>('[data-term-box]') ?? (active as HTMLElement), 'nearest');
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [pane]);
}
