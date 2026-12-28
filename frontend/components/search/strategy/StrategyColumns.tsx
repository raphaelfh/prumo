/** The concepts, then the PubMed pane: beside them from 56rem of the view's own width, under them below that. */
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
          ? 'grid gap-4 @[56rem]/strategy:grid-cols-[minmax(0,36em)_minmax(0,1fr)] @[56rem]/strategy:items-start'
          : undefined
      }
    >
      <div className="min-w-0 space-y-4">{children}</div>
      {pane}
    </div>
  );
}
