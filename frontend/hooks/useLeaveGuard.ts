/**
 * The leave guard (R7): a page that holds unsaved edits calls `useLeaveGuard`;
 * every exit the shell offers goes through `useGuardedNavigate` (a navigation)
 * or `useGuardedAction` (an exit that always leaves, such as sign-out) and
 * waits for the answer in `LeaveGuardDialog`.
 *
 * A guarded page must live under `AppShell`, the only place `LeaveGuardDialog`
 * is mounted: the full-screen run routes mount none, so a question asked there
 * would never be shown.
 *
 * Not covered: the browser's Back button, links in the notification centre, a
 * session that expires by itself. A reload or a closed tab gets the browser's
 * own question through `beforeunload`.
 */
import {useCallback, useEffect, useRef} from 'react';
import {useNavigate, type NavigateOptions} from 'react-router';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {anyStartText} from '@/stores/protocolStartText';

/**
 * `stays(to)` says whether going to `to` keeps this page, as another view of
 * it does: that never asks. The latest function is the one called, so a new
 * identity on every render neither resets the guard nor drops a waiting exit.
 *
 * While a question is open the guard can turn off two ways. The page goes
 * away: the waiting exit is forgotten. The edits were saved meanwhile (the
 * page is still mounted): the exit the user asked for runs, nothing is lost.
 */
export function useLeaveGuard(active: boolean, stays: (to: string) => boolean): void {
  const latest = useRef(stays);
  useEffect(() => {
    latest.current = stays;
  }, [stays]);

  // Declared first, so it is the one that sees a page going away.
  useEffect(
    () => () => useLeaveGuardStore.setState({stays: null, pending: null}),
    [],
  );

  useEffect(() => {
    if (!active) {
      const {pending} = useLeaveGuardStore.getState();
      if (pending !== null) {
        useLeaveGuardStore.setState({pending: null});
        pending();
      }
      return undefined;
    }
    useLeaveGuardStore.setState({stays: (to) => latest.current(to)});
    const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', warnBeforeUnload);
      useLeaveGuardStore.setState({stays: null});
    };
  }, [active]);
}

/** Ask first when the page in front would lose unsaved edits; `run` is the exit. */
function guard(to: string | null, run: () => void): void {
  const {stays} = useLeaveGuardStore.getState();
  // Text typed in a protocol start box is kept in a store, so a move inside the app loses nothing;
  // an exit that always leaves (`to` null) would lose it, from whatever page it is asked.
  const textLost = to === null && anyStartText();
  if (!textLost && (stays === null || (to !== null && stays(to)))) {
    run();
    return;
  }
  const active = document.activeElement;
  useLeaveGuardStore.setState({pending: run, asker: active instanceof HTMLElement ? active : null});
}

/**
 * `useNavigate`, asking first while the page holds unsaved edits. `onNavigate`
 * runs when the navigation does (at once, or after "Leave without saving"),
 * never when the user stays: the phone drawer closes there.
 */
export function useGuardedNavigate(): (to: string, options?: NavigateOptions, onNavigate?: () => void) => void {
  const navigate = useNavigate();
  return useCallback(
    (to, options, onNavigate) =>
      guard(to, () => {
        navigate(to, options);
        onNavigate?.();
      }),
    [navigate],
  );
}

/** An exit that always leaves, sign-out included: the whole action waits for the answer. */
export function useGuardedAction(): (run: () => void) => void {
  return useCallback((run) => guard(null, run), []);
}

/**
 * The answer "Leave without saving": run what waited. The guard stays on: the
 * page's own unmount turns it off, so an exit that fails (a sign-out) leaves
 * the edits protected.
 */
export function confirmLeave(): void {
  const {pending} = useLeaveGuardStore.getState();
  useLeaveGuardStore.setState({pending: null});
  pending?.();
}

/** The answer "Keep editing". */
export function keepEditing(): void {
  useLeaveGuardStore.setState({pending: null});
}
