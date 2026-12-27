/**
 * The leave guard's state: the page that holds unsaved edits, and the exit that waits for an answer.
 *
 * `BrowserRouter` has no `useBlocker`, so the shell asks itself: every exit it offers goes through
 * `useGuardedNavigate` or `useGuardedAction` (hooks/useLeaveGuard.ts) and lands here when something
 * would be lost. Two more things outlive their page and are lost only when the session ends:
 * start-box text (stores/protocolStartText.ts) and unsaved screening answers
 * (lib/screening/answerQueue.ts).
 */
import {create} from 'zustand';

/** A page while it holds unsaved edits. Its identity says which page a waiting exit asked about. */
export interface GuardedPage {
  /** Does going to `to` keep this page, as another view of it does? */
  stays: (to: string) => boolean;
  /** The person answered *Leave without saving* about going to `to`; the exit has yet to run. */
  confirmed?: (to: string | null) => void;
}

interface WaitingExit {
  run: () => void;
  /** Where it goes; null for sign-out. */
  to: string | null;
  /** The page whose edits it would lose, until that page saves them. */
  page: GuardedPage | null;
  /** Whether it ends what is kept in memory too (sign-out): start-box text and unsaved screening answers. */
  endsSession: boolean;
  /** What was refused since it was asked, for a sign-out: said before the person leaves. */
  refused: string[];
}

interface LeaveGuardState {
  page: GuardedPage | null;
  /** The dialog is open while this is set. */
  waiting: WaitingExit | null;
  /** The element that asked: it gets focus back after "Keep editing". */
  asker: HTMLElement | null;
}

export const useLeaveGuardStore = create<LeaveGuardState>(() => ({page: null, waiting: null, asker: null}));
