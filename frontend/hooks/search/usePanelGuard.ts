/**
 * The panel of the Search section, named by `searchPanel` in the URL, with what
 * is typed in it kept out of the URL. While that is unsaved every way out asks
 * first: the shell's exits through the leave guard, and the browser's Back,
 * which `BrowserRouter` cannot block, by putting the panel back and then asking.
 */
import {useEffect, useRef, useState} from 'react';
import {useLocation, useNavigate, useNavigationType, useSearchParams} from 'react-router';

import {useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {resolveProjectSection} from '@/lib/projectSection';

const PARAM = 'searchPanel';

interface PanelGuardInput {
  /** `searchPanel` of the URL. */
  panel: string | null;
  unsaved: boolean;
  /**
   * Unsaved work beside the panels. It arms the leave guard only: a move inside
   * the Search section never asks because of it, and `discard` never drops it.
   */
  alsoUnsaved: boolean;
  /** That work is sent as the person leaves, so only the guard's other exits ask. */
  sentOnLeave: boolean;
  /** The person left without saving: that work is not sent after all. */
  abandonAlso: () => void;
  /** Drops what was typed. */
  discard: () => void;
  /** Takes the focus on close when the button that opened the panel is gone. */
  fallbackFocus: () => HTMLElement | null;
}

export function usePanelGuard({panel, unsaved, alsoUnsaved, sentOnLeave, abandonAlso, discard, fallbackFocus}: PanelGuardInput) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const guardedNavigate = useGuardedNavigate();
  const [searchParams] = useSearchParams();

  // The panel last on screen: the one that stays while the URL is away from it.
  // Unsaved text is its own, so another panel in the URL does not take its place.
  const [held, setHeld] = useState(panel);
  if (panel !== null && panel !== held && !unsaved) setHeld(panel);

  const url = (next: string | null) => {
    const params = new URLSearchParams(searchParams);
    if (next === null) params.delete(PARAM);
    else params.set(PARAM, next);
    return `${location.pathname}?${params.toString()}`;
  };

  const inSection = (target: URL) =>
    target.pathname === location.pathname && resolveProjectSection(target.searchParams) === 'search';

  // One guard for the section: a second `useLeaveGuard` would overwrite it.
  useLeaveGuard(
    unsaved || alsoUnsaved,
    (to) => {
      const target = new URL(to, window.location.origin);
      const keepsPanel = !unsaved || (inSection(target) && target.searchParams.get(PARAM) === held);
      return keepsPanel && (!alsoUnsaved || inSection(target) || sentOnLeave);
    },
    (to) => {
      // A question about a panel alone leaves that work to be sent.
      const leaves = to === null || !inSection(new URL(to, window.location.origin));
      if (leaves && alsoUnsaved && !sentOnLeave) abandonAlso();
    },
  );

  // Opened by its URL: put the list under the panel, so Back lands in the section.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    if (panel === null) return;
    navigate(url(null), {replace: true});
    navigate(url(panel));
  });

  // The URL moved to another panel, or to none.
  const last = useRef({key: location.key, panel});
  useEffect(() => {
    if (last.current.key === location.key) return;
    const from = last.current.panel;
    last.current = {key: location.key, panel};
    if (from === null || panel === from) return;
    if (navigationType === 'POP' && unsaved) {
      // The way back is the hook's own move: it drops nothing when it lands.
      last.current = {key: location.key, panel: from};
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
    /** Closes without a question: what was typed is saved. */
    done() {
      opener.current = null;
      discard();
      navigate(url(null), {replace: true});
    },
  };
}
