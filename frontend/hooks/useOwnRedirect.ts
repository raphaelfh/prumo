/**
 * A redirect the page makes by itself, once the server has told it something. It never undoes a press.
 *
 * The router writes the address at the press, and draws the new page in a React transition. Until that page is
 * drawn (as long as its code takes to load) the old one is alive with the old address, and an answer
 * that comes then would make it write that address back over the one the person asked for.
 */
import {useContext, useEffect, useRef} from 'react';
import {UNSAFE_NavigationContext, useLocation, type Location} from 'react-router';

/** Runs `redirect` once for each `cause` (null or false: none), while the address is the one on screen. */
export function useOwnRedirect(cause: string | boolean | null, redirect: () => void): void {
  const {key} = useLocation();
  // `useLocation` is the address on screen. The router's history holds the one in force, and only here:
  // `window.location` is not the address of a MemoryRouter.
  const history = useContext(UNSAFE_NavigationContext).navigator as unknown as {location: Location};
  const latest = useRef(redirect);
  useEffect(() => {
    latest.current = redirect;
  });
  useEffect(() => {
    if (cause === null || cause === false) return undefined;
    const run = () => {
      if (history.location.key === key) latest.current();
    };
    run();
    // Back, before the page asked for was drawn: this one stays, and nothing renders it again.
    window.addEventListener('popstate', run);
    return () => window.removeEventListener('popstate', run);
  }, [cause, key, history]);
}
