/**
 * The panel of the Sources view, named by `searchPanel` in the URL, with what
 * is typed in it kept out of the URL. While that is unsaved every way out asks
 * first: the shell's exits through the leave guard, and the browser's Back,
 * which `BrowserRouter` cannot block, by putting the panel back and then asking.
 * Going to Articles is no way out: the panel is kept as it is, whatever the URL
 * names meanwhile, and written back into it on return.
 */
import {useEffect, useRef, useState} from 'react';
import {useLocation, useNavigate, useNavigationType, useSearchParams} from 'react-router';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {resolveProjectSection} from '@/lib/projectSection';
import {ARTICLES_VIEW_PARAM, articlesViewOf} from '@/lib/protocol/view';

const PARAM = 'searchPanel';

interface PanelGuardInput {
  /** `searchPanel` of the URL. */
  panel: string | null;
  /** What that panel had is gone, so it is not opened, and leaves the URL. */
  isLost: boolean;
  unsaved: boolean;
  /** Drops what was typed. */
  discard: () => void;
  /** Takes the focus on close when the button that opened the panel is gone. */
  fallbackFocus: () => HTMLElement | null;
}

export function usePanelGuard({panel: asked, isLost, unsaved, discard, fallbackFocus}: PanelGuardInput) {
  const named = isLost ? null : asked;
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const guardedNavigate = useGuardedNavigate();
  const [searchParams] = useSearchParams();
  const active = useViewActive();

  // The panel on screen. The URL names it, but for two moments: while Articles is shown it stays as it
  // was, and on return it holds against the entry `until`, until the effect below has put it in the URL.
  // `finished`: its search was saved while Articles was shown, so an entry that still names it opens nothing.
  const [kept, setKept] = useState({active, panel: named, until: null as string | null, finished: null as string | null});
  let now = kept;
  if (!active) {
    if (kept.active) now = {...kept, active: false, until: null};
  } else if (!kept.active) {
    const wanted = named === kept.finished ? null : named;
    const panel = unsaved ? kept.panel : (wanted ?? kept.panel);
    now = {active, panel, until: panel === named ? null : location.key, finished: null};
  } else if (kept.until !== location.key && kept.panel !== named) {
    now = {...kept, panel: named, until: null};
  }
  if (now !== kept) setKept(now);
  const {panel} = now;

  // The panel last on screen: the one that stays while the URL is away from it.
  // Unsaved text is its own, so another panel in the URL does not take its place.
  const [held, setHeld] = useState(panel);
  if (panel !== null && panel !== held && !unsaved) setHeld(panel);

  const url = (next: string | null) => {
    const params = new URLSearchParams(searchParams);
    if (next === null) params.delete(PARAM);
    else {
      params.set('tab', 'articles');
      params.set(ARTICLES_VIEW_PARAM, 'sources');
      params.set(PARAM, next);
    }
    return `${location.pathname}?${params.toString()}`;
  };

  // One guard for the page: a second `useLeaveGuard` would overwrite it.
  useLeaveGuard(unsaved, (to) => {
    const target = new URL(to, window.location.origin);
    const inPage = target.pathname === location.pathname && resolveProjectSection(target.searchParams) === 'articles';
    // From Articles any address of Sources finds the panel again.
    return inPage && (!active || articlesViewOf(target.searchParams) === 'articles' || target.searchParams.get(PARAM) === held);
  });

  // Opened by its URL: put the list under the panel, so Back lands in the section.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    if (panel === null) return;
    navigate(url(null), {replace: true});
    navigate(url(panel));
  });

  // Only as an entry is reached: the panel is also lost while a move out of it lands.
  const reached = useRef<string | null>(null);
  useEffect(() => {
    if (reached.current === location.key) return;
    reached.current = location.key;
    if (isLost) navigate(url(null), {replace: true});
  });

  // The URL moved to another panel, or to none.
  const last = useRef({key: location.key, panel, active});
  useEffect(() => {
    const returned = active && !last.current.active;
    if (!active || returned) {
      // A move between the views, or one under Articles, drops nothing and asks nothing.
      last.current = {key: location.key, panel, active};
      if (returned && panel !== named) navigate(url(panel), {replace: true});
      return;
    }
    if (last.current.key === location.key) return;
    const from = last.current.panel;
    last.current = {key: location.key, panel, active};
    if (from === null || panel === from) return;
    if (navigationType === 'POP' && unsaved) {
      // The way back is the hook's own move: it drops nothing when it lands.
      last.current = {key: location.key, panel: from, active};
      navigate(url(from));
      guardedNavigate(url(panel), {replace: true}, discard);
    } else {
      // Nothing to lose, or an exit the person already confirmed.
      discard();
    }
  });

  // Closing gives the focus back to what opened the panel. One panel that opened
  // another took that button with it.
  const opener = useRef<HTMLElement | null>(null);
  const shown = panel !== null || unsaved;
  useEffect(() => {
    if (shown || !opener.current) return;
    (opener.current.isConnected ? opener.current : fallbackFocus())?.focus();
    opener.current = null;
  }, [shown, fallbackFocus]);

  return {
    /** The panel on screen, or the one that will be on return to this view. */
    panel,
    /** Opens `next`; `load` puts a text in its box, asking first if that would drop one. */
    open(next: string, load?: () => void) {
      if (next === panel && !load) return;
      if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
      const show = () => {
        discard();
        load?.();
        // This move is the hook's own: nothing more to drop when it lands.
        last.current = {...last.current, panel: next};
        navigate(url(next), {replace: panel !== null});
      };
      if (!unsaved) show();
      else guardedNavigate(url(null), {replace: true}, show);
    },
    close() {
      guardedNavigate(url(null), {replace: true}, discard);
    },
    /** Closes without a question: what was typed is saved. Under Articles it moves nobody. */
    done() {
      opener.current = null;
      discard();
      if (!active) {
        setKept((current) => ({...current, panel: null, finished: current.panel}));
        if (named === null) return;
      }
      navigate(url(null), {replace: true});
    },
  };
}
