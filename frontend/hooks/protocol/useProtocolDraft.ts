import {useMutation, useQuery, useQueryClient, type QueryClient, type UseMutationResult, type UseQueryResult} from '@tanstack/react-query';
import {useCallback, useLayoutEffect, useSyncExternalStore, type RefObject} from 'react';

import {useAuth} from '@/contexts/AuthContext';
import {focusVersionsControl} from '@/hooks/protocol/headerFocus';
import {invalidateProtocol} from '@/hooks/protocol/invalidateProtocol';
import {ApiError} from '@/integrations/api/client';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchDraft, startDraft, type ProtocolDraft, type ProtocolDraftState} from '@/services/protocolDraftService';
import {
  clearStartText,
  forgetSentText,
  noteSentText,
  returnStartText,
  sentTextOf,
  startTextOf,
} from '@/stores/protocolStartText';

export const DRAFT_POLL_MS = 2000;

const gaveNothing = (draft: ProtocolDraft): boolean => draft.status === 'failed' || draft.status === 'nothing';

/** The caller's own draft that gave nothing back, latest or kept beside a colleague's. */
export function myEndedDraft(state: ProtocolDraftState | undefined): ProtocolDraft | null {
  const own = [state?.draft, state?.kept].find((draft) => draft?.mine && gaveNothing(draft));
  return own ?? null;
}

/** The server has `text`: this browser lets go of it, unless the person has changed it since. */
function release(projectId: string, text: string): void {
  if (startTextOf(projectId).trim() === text.trim()) clearStartText(projectId);
}

/**
 * A POST whose answer never came: a new draft of mine in the state says it arrived. A running or
 * finished one takes the held text; one that gave nothing is told apart by the text it gives back.
 */
function settleSent(projectId: string, {draft}: ProtocolDraftState): void {
  const sent = sentTextOf(projectId);
  if (!sent || !draft?.mine || draft.id === sent.before) return;
  if (gaveNothing(draft)) {
    if (draft.input_text?.trim() !== sent.text.trim()) return;
  } else {
    // Nothing was read before sending: a finished draft could be an old one.
    if (draft.status === 'done' && sent.before === undefined) return;
    release(projectId, sent.text);
  }
  forgetSentText(projectId);
}

/**
 * One state read, and what follows from it: a sent text is settled, the text of my draft that gave
 * nothing goes back to the box, and a draft newer than the protocol on screen makes the page read it
 * again. A read cancelled meanwhile (another account, the page gone) is followed by nothing.
 */
async function readDraft(
  queryClient: QueryClient,
  projectId: string,
  userId: string | undefined,
  signal: AbortSignal,
): Promise<ProtocolDraftState> {
  const result = await fetchDraft(projectId);
  if (!result.ok) throw result.error;
  if (signal.aborted) return result.data;
  settleSent(projectId, result.data);
  const mine = myEndedDraft(result.data);
  if (mine?.input_text) returnStartText(projectId, mine.id, mine.input_text);
  const version = result.data.draft?.version;
  const documentKey = protocolKeys.document(projectId);
  const shown = queryClient.getQueryData<ProtocolRead>(documentKey);
  if (shown && version != null && version > (shown.version ?? 0)) {
    void queryClient.invalidateQueries({queryKey: documentKey});
    void invalidateProtocol(queryClient, projectId, userId);
  }
  return result.data;
}

/** The read's options, the same for the page's poll and for the look after a POST went wrong. */
const readOptions = (queryClient: QueryClient, projectId: string, userId: string | undefined) => ({
  queryKey: protocolKeys.draft(projectId),
  queryFn: ({signal}: {signal: AbortSignal}) => readDraft(queryClient, projectId, userId, signal),
  staleTime: 0,
  // Offline, it fails and says so, instead of waiting in silence.
  networkMode: 'always' as const,
});

/** Where the project's draft is. `enabled` is the right to edit: only managers may ask. */
export function useProtocolDraft(projectId: string, enabled: boolean): UseQueryResult<ProtocolDraftState, Error> {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  return useQuery<ProtocolDraftState, Error>({
    ...readOptions(queryClient, projectId, user?.id),
    enabled,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // A failed poll keeps the last answer, so polling goes on while that answer says running.
    refetchInterval: (query) => (query.state.data?.draft?.status === 'running' ? DRAFT_POLL_MS : false),
  });
}

/** Why a start was refused; `why` is null when what the state now shows says it all. */
export class DraftRefused extends Error {
  constructor(
    readonly why: 'tooMany' | 'notStarted' | NonNullable<ProtocolDraftState['engine_problem']> | null,
    /** The POST may still have arrived: a later read can prove it and take the refusal back. */
    readonly unknown: boolean,
  ) {
    super('draft refused');
  }
}

async function sendDraft(queryClient: QueryClient, projectId: string, userId: string | undefined, text: string) {
  const options = readOptions(queryClient, projectId, userId);
  const {queryKey} = options;
  const known = queryClient.getQueryData<ProtocolDraftState>(queryKey);
  noteSentText(projectId, {text, before: known ? (known.draft?.id ?? null) : undefined});
  const result = await startDraft(projectId, text);
  // A read already on its way would put the old state back.
  await queryClient.cancelQueries({queryKey});
  if (result.ok) {
    forgetSentText(projectId);
    queryClient.setQueryData(queryKey, result.data);
    // The server has the text now, so this browser lets go of it: leaving asks nothing.
    const {draft} = result.data;
    if (draft?.mine && draft.input_text) returnStartText(projectId, draft.id, draft.input_text);
    else release(projectId, text);
    return result.data;
  }
  const status = result.error instanceof ApiError ? result.error.status : 0;
  // No answer, or a server that broke: the draft may exist. Anything else is a plain no.
  const unknown = status === 0 || status === 408 || status >= 500;
  if (!unknown) forgetSentText(projectId);
  if (!unknown && status !== 409) throw new DraftRefused(status === 429 ? 'tooMany' : 'notStarted', false);
  // Look before saying anything.
  const state = await queryClient.fetchQuery(options).catch(() => null);
  if (unknown && state && !sentTextOf(projectId)) return state;
  if (status === 409 && state?.draft?.status === 'running') throw new DraftRefused(null, false);
  if (status === 409 && state?.engine_problem) throw new DraftRefused(state.engine_problem, false);
  throw new DraftRefused('notStarted', unknown);
}

export function useStartDraft(projectId: string): UseMutationResult<ProtocolDraftState, Error, string> {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  return useMutation<ProtocolDraftState, Error, string>({
    mutationFn: (text) => sendDraft(queryClient, projectId, user?.id, text),
    networkMode: 'always',
  });
}

/** Whether the page's last read of the protocol failed. It only looks: the page owns that read. */
export function useDocumentReadFailed(projectId: string): boolean {
  const queryClient = useQueryClient();
  const subscribe = useCallback((notify: () => void) => queryClient.getQueryCache().subscribe(notify), [queryClient]);
  return useSyncExternalStore(subscribe, () => queryClient.getQueryState(protocolKeys.document(projectId))?.status === 'error');
}

/** Where focus lands when a wait that held it is over. */
export const OUTCOME = {'data-draft-outcome': true, tabIndex: -1};

/**
 * A wait line that holds the focus when it goes hands it to what came of the wait, or to the page's
 * bar. Focus anywhere else is never moved.
 */
export function useFocusHandOff(line: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const node = line.current;
    return () => {
      if (!node || document.activeElement !== node) return;
      // Once the screen that replaces it is drawn.
      queueMicrotask(() => {
        if (node.isConnected) return;
        const outcome = document.querySelector<HTMLElement>('[data-draft-outcome]');
        if (outcome) outcome.focus();
        else focusVersionsControl();
      });
    };
  }, [line]);
}
