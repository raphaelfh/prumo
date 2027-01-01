/**
 * The heading of a view takes the focus when a control outside the view led here: a tab, the sidebar, a button of
 * Setup. Left on that control, Enter would press it again and not the button of the page. A row that one comes back
 * to takes it over after this.
 */
import {useEffect, type RefObject} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {isDialogOpen} from '@/hooks/useKeyboardShortcuts';
import {isLanding, type TO_HEADING} from '@/lib/screening/place';

export function useLedToHeading(headingRef: RefObject<HTMLHeadingElement | null>): void {
  const {state, key} = useLocation();
  const [searchParams] = useSearchParams();
  // The sidebar names no view, and a member stays at that address.
  const isLed = (state as Partial<typeof TO_HEADING> | null)?.toHeading === true || isLanding(searchParams);
  useEffect(() => {
    // After a covering panel has given the page back.
    if (isLed && !isDialogOpen()) headingRef.current?.focus();
  }, [isLed, key, headingRef]);
}
