/**
 * The concepts beside the PubMed pane: two columns from 900 px of the view's own
 * width, the pane second; one column below, the pane first. CSS draws both; the
 * order of the nodes follows the width, so that Tab goes as the eye does.
 */
import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
import {flushSync} from 'react-dom';

/** As `@[56.25rem]/strategy` below. */
const TWO_COLUMNS_PX = 900;

interface StrategyColumnsProps {
  children: ReactNode;
  /** `null`: there is no document yet, so one plain column. */
  pane: ReactNode;
}

export function StrategyColumns({children, pane}: StrategyColumnsProps) {
  const grid = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const {width} = entry.contentRect;
      // A hidden view has no width: it keeps its order.
      if (!width) return;
      const held = document.activeElement;
      flushSync(() => setNarrow(width < TWO_COLUMNS_PX));
      // A node that moves drops the focus it holds.
      if (held instanceof HTMLElement && held !== document.activeElement && element.contains(held)) {
        held.focus({preventScroll: true});
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const column = (
    <div key="column" className="min-w-0 space-y-4">
      {children}
    </div>
  );
  const beside = <Fragment key="pane">{pane}</Fragment>;

  return (
    <div
      ref={grid}
      data-strategy-columns
      className={
        pane
          ? 'grid gap-4 @[56.25rem]/strategy:grid-cols-[minmax(0,36em)_minmax(0,1fr)] @[56.25rem]/strategy:items-start'
          : undefined
      }
    >
      {narrow ? [beside, column] : [column, beside]}
    </div>
  );
}
