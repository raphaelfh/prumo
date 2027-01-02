/**
 * A text control of the form setup while somebody types in it: a cell of the grid, a control of the details
 * pane, the box of a list of options. Leaving the control saves what it holds. What would take the text
 * away meanwhile asks first: a reload, the end of the session and, unless the control saves as it goes
 * (`savedOnExit`), another page. A question on screen is not a way of leaving the control.
 */
import type {FocusEvent} from 'react';

import {useLeaveGuard} from '@/hooks/useLeaveGuard';

export function useTypedCell(
  typed: boolean,
  commit: () => void,
  {savedOnExit = false}: {savedOnExit?: boolean} = {},
): {onBlur: (event: FocusEvent) => void} {
  useLeaveGuard(typed, () => savedOnExit);
  return {
    onBlur: ({relatedTarget}) => {
      if (!relatedTarget?.closest('[role="alertdialog"]')) commit();
    },
  };
}
