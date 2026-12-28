/**
 * What a person wrote in each project's search strategy and has not saved. The view can be left by
 * the browser's Back, which nothing can stop, and a save can end after it: the draft, the documents
 * sent without an answer and a conflict wait here for the return. It is kept in memory only, never
 * written to disk, and goes with the account.
 */
import {toast} from 'sonner';
import {create} from 'zustand';

import {sameDocument, type StrategyDocument} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

export interface StrategySession {
  /** `null`: nothing was edited, and what the server holds is shown. */
  local: {document: StrategyDocument | null; base: StrategyRead | null} | null;
  /** The query box on screen has a text the server refuses. */
  refused: boolean;
  /** `saving` for as long as a save runs, whichever visit started it. */
  status: 'idle' | 'saving' | 'failed';
  /** Why the last save failed, kept through further edits until one is saved. `null` while no unsaved edit has failed. */
  failure: unknown;
  /** The strategy is on screen, where the person sees how a save ends. */
  visible: boolean;
  conflict: {current: StrategyRead; yourQueryText: string} | null;
  /** Documents sent whose answer never came: the server may hold one of them. */
  lost: StrategyDocument[];
  /** The version the last save of this session stored. */
  own: number | null;
  /** The delay before the next save. */
  timer: number | undefined;
  revision: number;
  /** Grows only when the person puts another strategy in place themselves: started over, or the protocol's. */
  restarts: number;
}

const EMPTY: StrategySession = {
  local: null,
  refused: false,
  status: 'idle',
  failure: null,
  visible: false,
  conflict: null,
  lost: [],
  own: null,
  timer: undefined,
  revision: 0,
  restarts: 0,
};

/** By project id. */
export const useStrategyDrafts = create<Record<string, StrategySession>>(() => ({}));

export const useStrategySession = (projectId: string): StrategySession =>
  useStrategyDrafts((state) => state[projectId] ?? EMPTY);

/** The same, for the save loop and handlers (not a subscription). */
export const strategySessionOf = (projectId: string): StrategySession =>
  useStrategyDrafts.getState()[projectId] ?? EMPTY;

export const patchStrategyDraft = (projectId: string, change: Partial<StrategySession>): void =>
  useStrategyDrafts.setState({[projectId]: {...strategySessionOf(projectId), ...change}});

/** The draft differs from what the server is known to hold. */
export function isDirty({local, lost}: StrategySession): boolean {
  if (!local?.document) return false;
  return lost.length > 0 || local.base === null || !sameDocument(local.document, local.base.document);
}

const anyUnsaved = (sessions: Record<string, StrategySession>): boolean =>
  Object.values(sessions).some((session) => session.conflict !== null || isDirty(session));

/** Whether any project's strategy has an edit not saved, or a conflict: the end of the session loses it. */
export const anyUnsavedStrategy = (): boolean => anyUnsaved(useStrategyDrafts.getState());
export const useAnyUnsavedStrategy = (): boolean => useStrategyDrafts(anyUnsaved);

/** The message that a project's strategy was not saved. */
export const notSavedToastId = (projectId: string): string => `strategy-not-saved-${projectId}`;

export function clearAllStrategyDrafts(): void {
  for (const [projectId, {timer}] of Object.entries(useStrategyDrafts.getState())) {
    window.clearTimeout(timer);
    toast.dismiss(notSavedToastId(projectId));
  }
  useStrategyDrafts.setState({}, true);
}
