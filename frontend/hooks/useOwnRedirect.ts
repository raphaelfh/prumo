/**
 * A change of the address the page makes by itself: once the server has told it something, or to take out of the entry
 * a request that was met. It never undoes a press.
 *
 * The router writes the address at the press, and draws the new page in a React transition. Until that page is
 * drawn (as long as its code takes to load) the old one is alive with the old address, and an answer
 * that comes then would make it write that address back over the one the person asked for.
 */
import {useCallback, useContext, useEffect, useRef} from 'react';
import {UNSAFE_NavigationContext, useLocation, type Location} from 'react-router';

/** Tells whether the address on screen is the one in force: not while a page asked for is still to be drawn. */
export function useIsInForce(): () => boolean {
  const {key} = useLocation();
  // `useLocation` is the address on screen. The router's history holds the one in force, and only here:
  // `window.location` is not the address of a MemoryRouter.
  const history = useContext(UNSAFE_NavigationContext).navigator as unknown as {location: Location};
  return useCallback(() => history.location.key === key, [history, key]);
}

/** Runs `redirect` once for each `cause` (null or false: none), while the address is the one on screen. */
export function useOwnRedirect(cause: string | boolean | null, redirect: () => void): void {
  const isInForce = useIsInForce();
  const latest = useRef(redirect);
  useEffect(() => {
    latest.current = redirect;
  });
  useEffect(() => {
    if (cause === null || cause === false) return undefined;
    const run = () => {
      if (isInForce()) latest.current();
    };
    run();
    // Back, before the page asked for was drawn: this one stays, and nothing renders it again.
    window.addEventListener('popstate', run);
    return () => window.removeEventListener('popstate', run);
  }, [cause, isInForce]);
}
