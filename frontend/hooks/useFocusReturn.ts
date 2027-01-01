import {useState} from 'react';

import {focusedOpener, returnFocus} from '@/lib/dialogOpener';

/** The `onCloseAutoFocus` of a dialog opened by state: the focus goes back to what opened it. */
export function useFocusReturn(open: boolean): (event: Event) => void {
  // Read during the render that opens: by the effects, the menu that held the opener is closed.
  const [opening, setOpening] = useState(() => ({open, opener: open ? focusedOpener() : null}));
  if (opening.open !== open) setOpening({open, opener: open ? focusedOpener() : opening.opener});
  return (event) => returnFocus(event, opening.opener);
}
