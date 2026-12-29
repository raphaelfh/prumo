/** The strategy and its notes, then what PubMed says: beside them from 56rem of the view's own width, under them below that. */
import type {ReactNode} from 'react';

interface StrategyColumnsProps {
  children: ReactNode;
  /** `null`: there is no document yet, so one plain column. */
  pane: ReactNode;
}

export function StrategyColumns({children, pane}: StrategyColumnsProps) {
  return (
    <div
      className={
        pane
          ? 'grid gap-3 @[56rem]/strategy:grid-cols-[minmax(0,11fr)_minmax(0,10fr)] @[56rem]/strategy:items-start'
          : undefined
      }
    >
      <div className="min-w-0 space-y-3">{children}</div>
      {pane}
    </div>
  );
}
