/**
 * The leave guard's state: whether the page in front holds unsaved edits, and
 * what is waiting for the user's answer.
 *
 * `BrowserRouter` has no `useBlocker`, so the shell asks itself: every exit it
 * offers goes through `useGuardedNavigate` or `useGuardedAction`
 * (hooks/useLeaveGuard.ts) and lands here when a page has said it would lose
 * something.
 */
import {create} from 'zustand';

interface LeaveGuardState {
  /** Set while a page holds unsaved edits: does going to `to` keep that page? */
  stays: ((to: string) => boolean) | null;
  /** What waits for an answer; the dialog is open while it is set. */
  pending: (() => void) | null;
  /** The element that asked: it gets focus back after "Keep editing". */
  asker: HTMLElement | null;
}

export const useLeaveGuardStore = create<LeaveGuardState>(() => ({stays: null, pending: null, asker: null}));
