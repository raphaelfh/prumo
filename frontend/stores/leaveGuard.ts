/**
 * The leave guard's state: the pages that hold unsaved edits, and the exit that waits for an answer.
 *
 * Every exit goes through `useGuardedNavigate`, `useGuardedAction` or `useGuardedHistory`
 * (hooks/useLeaveGuard.ts) and lands here when something would be lost. Two more things outlive their page and are lost only when the session ends:
 * start-box text (stores/protocolStartText.ts) and unsaved screening answers
 * (lib/screening/answerQueue.ts).
 */
import {create} from 'zustand';

/**
 * `failed`: why was said already, in a toast, and trying again is all there is to do. `goTo` takes the
 * person to what stands in the way; it is called once the question has closed.
 */
export type SaveOutcome = 'saved' | 'failed' | {goTo: () => void};

/** A page, or a view of one, while it holds unsaved edits. Its identity says which ones a waiting exit asked about. */
export interface GuardedPage {
  /** Does going to `to` keep this page, as another view of it does? */
  stays: (to: string) => boolean;
  /** The person answered *Leave without saving* about going to `to`; the exit has yet to run. */
  confirmed: (to: string | null) => void;
  /** Can what it holds be saved as it is now? */
  canSave: () => boolean;
  save: () => Promise<SaveOutcome>;
  /** Is it about to save what it holds without being asked? */
  savesItself: () => boolean;
  /** Does it save as it goes? Then another page asks nothing about it. */
  savesAsItGoes: () => boolean;
}

export interface WaitingExit {
  run: () => void;
  /** Where it goes; null for sign-out and for a move inside the page. */
  to: string | null;
  /** The pages whose edits it would lose; each goes from here once it saved them. */
  pages: readonly GuardedPage[];
  /** Every one of them can save. */
  canSave: boolean;
  /** *Save and leave* was chosen, and the save is on its way. */
  saving: boolean;
  /** The pages save themselves, and the exit waits for it: nothing is asked yet. */
  quiet: boolean;
  /** Whether it ends what is kept in memory too (sign-out): start-box text and unsaved screening answers. */
  endsSession: boolean;
  /** What was refused since it was asked, for a sign-out: said before the person leaves. */
  refused: string[];
}

interface LeaveGuardState {
  pages: readonly GuardedPage[];
  /** The dialog is open while this is set. */
  waiting: WaitingExit | null;
  /** The element that asked: it gets focus back after "Keep editing". */
  asker: HTMLElement | null;
  /** In place of `asker`, after a save that did not go through. */
  goTo: (() => void) | null;
}

/**
 * Asks each open dialog whether it holds typed text (components/ui/typed-text-question.tsx). The dialog asks
 * by itself before it closes; the end of the session asks here.
 */
const openDialogs = new Set<() => boolean>();
export const anyTypedText = (): boolean => [...openDialogs].some((holdsText) => holdsText());
/** Returns what ends it. */
export function noteDialog(holdsText: () => boolean): () => void {
  openDialogs.add(holdsText);
  return () => void openDialogs.delete(holdsText);
}

export const useLeaveGuardStore = create<LeaveGuardState>(() => ({pages: [], waiting: null, asker: null, goTo: null}));
