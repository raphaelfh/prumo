/**
 * The leave guard (R7): a page that holds unsaved edits calls `useLeaveGuard`;
 * every exit the shell offers goes through `useGuardedNavigate` (a navigation)
 * or `useGuardedAction` (an exit that always leaves, such as sign-out) and
 * waits for the answer in `LeaveGuardDialog`.
 *
 * Not covered: the browser's Back button, links in the notification centre, a
 * session that expires by itself. A reload or a closed tab gets the browser's
 * own question through `beforeunload`.
 */
import {useCallback, useEffect, useRef} from 'react';
import {useNavigate, type NavigateOptions} from 'react-router';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

/**
 * `stays(to)` says whether going to `to` keeps this page, as another view of
 * it does: that never asks. The latest function is the one called, so a new
 * identity on every render neither resets the guard nor drops a waiting exit.
 */
export function useLeaveGuard(active: boolean, stays: (to: string) => boolean): void {
  const latest = useRef(stays);
  useEffect(() => {
    latest.current = stays;
  });

  useEffect(() => {
    if (!active) return undefined;
    useLeaveGuardStore.setState({stays: (to) => latest.current(to)});
    const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', warnBeforeUnload);
      useLeaveGuardStore.setState({stays: null, pending: null});
    };
  }, [active]);
}

/** Ask first when the page in front would lose unsaved edits; `run` is the exit. */
function guard(to: string | null, run: () => void): void {
  const {stays} = useLeaveGuardStore.getState();
  if (stays === null || (to !== null && stays(to))) {
    run();
    return;
  }
  useLeaveGuardStore.setState({pending: run});
}

/** `useNavigate`, asking first while the page holds unsaved edits. */
export function useGuardedNavigate(): (to: string, options?: NavigateOptions) => void {
  const navigate = useNavigate();
  return useCallback((to, options) => guard(to, () => navigate(to, options)), [navigate]);
}

/** An exit that always leaves, sign-out included: the whole action waits for the answer. */
export function useGuardedAction(): (run: () => void) => void {
  return useCallback((run) => guard(null, run), []);
}

/** The answer "Leave without saving": stop guarding, then run what waited. */
export function confirmLeave(): void {
  const {pending} = useLeaveGuardStore.getState();
  useLeaveGuardStore.setState({stays: null, pending: null});
  pending?.();
}

/** The answer "Keep editing". */
export function keepEditing(): void {
  useLeaveGuardStore.setState({pending: null});
}
