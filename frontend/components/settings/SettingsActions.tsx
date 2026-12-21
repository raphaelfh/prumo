import type {ReactNode} from 'react';

import {SETTINGS_ROW_GRID} from './SettingsRow';

interface SettingsActionsProps {
  children: ReactNode;
  /** For a form whose groups carry no label column (radio lists): the buttons
   *  start at the form's own left edge instead of under a value column. */
  flush?: boolean;
}

/** A group's buttons, under the value column: primary `sm`, secondary `ghost sm`. */
export function SettingsActions({children, flush = false}: SettingsActionsProps) {
  if (flush) return <div className="mt-4 flex flex-wrap gap-2">{children}</div>;
  return (
    <div className={SETTINGS_ROW_GRID}>
      <div aria-hidden="true" className="hidden @[36rem]/settings:block" />
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
