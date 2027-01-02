import {useMutation, useQuery, useQueryClient, type QueryClient, type UseMutationResult, type UseQueryResult} from '@tanstack/react-query';
import {useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject} from 'react';

import {useAuth} from '@/contexts/AuthContext';
import {focusVersionsControl} from '@/hooks/protocol/headerFocus';
import {invalidateProtocol} from '@/hooks/protocol/invalidateProtocol';
import {ApiError} from '@/integrations/api/client';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {fetchDraft, startDraft, type ProtocolDraft, type ProtocolDraftState} from '@/services/protocolDraftService';
import {
  forThisAccount,
  gaveNothing,
  kindFor,
  requestIdOf,
  settleDrafts,
  startTextOf,
  useReturnedDraft,
  type DraftRequest,
} from '@/stores/protocolStartText';

export const DRAFT_POLL_MS = 2000;

/** The caller's own draft that gave nothing back, latest or kept beside a colleague's, while its text is held. */
export function useEndedDraft(projectId: string, state: ProtocolDraftState | undefined): ProtocolDraft | null {
  const returned = useReturnedDraft(projectId);
  const own = [state?.draft, state?.kept].find((draft) => draft?.id === returned && gaveNothing(draft));
  return own ?? null;
}

/** The finished drafts whose writes every other view was told of. */
const told = new Set<string>();

/**
 * What follows from a state the server sent: my requests and texts are settled, a draft newer than
 * the protocol on screen makes the page read it again, and a finished draft makes every other view
 * do so, once. That does not hang on the protocol held here: the draft may end while the page is
 * closed, and the page may read the protocol before the draft.
 */
function followState(queryClient: QueryClient, projectId: string, userId: string | undefined, state: ProtocolDraftState): void {
  settleDrafts(projectId, state);
  const version = state.draft?.version;
  const documentKey = protocolKeys.document(projectId);
  const shown = queryClient.getQueryData<ProtocolRead>(documentKey);
  if (shown && version != null && version > (shown.version ?? 0)) {
    void queryClient.invalidateQueries({queryKey: documentKey});
  }
  if (state.draft?.status === 'done' && !told.has(state.draft.id)) {
    told.add(state.draft.id);
    void invalidateProtocol(queryClient, projectId, userId);
  }
}

async function readDraft(
  queryClient: QueryClient,
  projectId: string,
  userId: string | undefined,
  signal: AbortSignal,
): Promise<ProtocolDraftState> {
  const result = await forThisAccount(fetchDraft(projectId));
  // Cancelled by a start: what it says was true before it.
  signal.throwIfAborted();
  if (!result.ok) throw result.error;
  followState(queryClient, projectId, userId, result.data);
  return result.data;
}

/** The read's options, the same for the page's poll and for the look after a POST went wrong. */
const readOptions = (queryClient: QueryClient, projectId: string, userId: string | undefined) => ({
  queryKey: protocolKeys.draft(projectId),
  queryFn: ({signal}: {signal: AbortSignal}) => readDraft(queryClient, projectId, userId, signal),
  staleTime: 0,
});

/** With today's drafts or question suggestions used: how long to wait before asking again. */
function untilFree(state: ProtocolDraftState | undefined): number | false {
  const times = [state?.limit_until, state?.again?.questions_until].filter((time) => time != null);
  if (times.length === 0) return false;
  const wait = Math.min(...times.map((time) => Date.parse(time))) - Date.now();
  // Past it and still refused: this clock is ahead of the server's.
  return wait > 0 ? wait + 1000 : 60_000;
}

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
    refetchInterval: ({state: {data}}) => (data?.draft?.status === 'running' ? DRAFT_POLL_MS : untilFree(data)),
  });
}

/** Why a start that reconsiders a draft is refused. */
export const REFUSED_AGAIN = ['DRAFTED_AGAIN', 'QUESTION_CHANGED', 'SCREENING_BEGUN', 'PROTOCOL_FINAL'] as const;

type Refusal =
  | 'tooMany'
  | 'notStarted'
  | Pick<ProtocolDraftState, 'engine_problem' | 'limit_until'>
  | {again: (typeof REFUSED_AGAIN)[number]}
  | {questionsUntil: string};

/** Why a start was refused; `why` is null when what the state now shows says it all. */
export class DraftRefused extends Error {
  constructor(
    readonly why: Refusal | null,
    /** A later read can still name this request's draft, and so take the refusal back. */
    readonly requestId: string,
  ) {
    super('draft refused');
  }
}

/** The state that says why a start was refused, when the state read does: the page then shows it by itself. */
export const refusalState = (error: Error | null) =>
  error instanceof DraftRefused && typeof error.why === 'object' && error.why && 'engine_problem' in error.why ? error.why : null;

/**
 * How a start is asked for: in the author's own words, or from a question chosen for a text. With
 * nothing said, the held text goes, and may be answered with questions. `again` names the draft that
 * another question reconsiders, only where the state read offers that; a suggestion always does.
 */
type StartHow =
  | {own: true; text?: string; again?: string}
  | {choice: NonNullable<DraftRequest['choice']>; text: string; again?: string}
  | {suggest: true; text: string; again: string}
  | undefined;

/** Sends the text, under the id of that request. */
async function sendDraft(queryClient: QueryClient, projectId: string, userId: string | undefined, how: StartHow) {
  const options = readOptions(queryClient, projectId, userId);
  const {queryKey} = options;
  // The previous API sends no `asks`, and refuses the keys that come with it.
  const asks = queryClient.getQueryData<ProtocolDraftState>(queryKey)?.asks === true;
  const text = how?.text ?? startTextOf(projectId);
  const choice = how && 'choice' in how ? how.choice : null;
  const again = how?.again;
  const kind: DraftRequest['kind'] = !asks ? 'draft' : how && 'suggest' in how ? 'suggest' : how ? 'draft' : kindFor(projectId, text);
  const id = requestIdOf(projectId, {text, kind, choice, again});
  const reconsiders = again ? {again} : {};
  const body = !asks
    ? {text, request_id: id}
    : choice
      ? {request_id: id, choice, ...reconsiders}
      : {text, request_id: id, kind, ...reconsiders};
  const result = await forThisAccount(startDraft(projectId, body));
  // A read already on its way would put the old state back.
  await forThisAccount(queryClient.cancelQueries({queryKey}));
  if (result.ok) {
    followState(queryClient, projectId, userId, result.data);
    queryClient.setQueryData(queryKey, result.data);
    return result.data;
  }
  const {status, code, details} = result.error instanceof ApiError ? result.error : {status: 0, code: '', details: undefined};
  // Refused for a reason the state read names, unlike the 429 of too many requests a minute.
  const named = status === 409 || code === 'PROTOCOL_DRAFT_LIMIT' || code === 'PROTOCOL_QUESTION_LIMIT';
  const look = status === 0 || status === 408 || named || status >= 500;
  if (!look) throw new DraftRefused(status === 429 ? 'tooMany' : 'notStarted', id);
  // The draft may exist, or another one does: look before saying anything.
  const state = await forThisAccount(queryClient.fetchQuery(options).catch(() => null));
  if ([state?.draft, state?.kept].some((draft) => draft?.request_id === id)) return state;
  const refused = REFUSED_AGAIN.find((reason) => reason === code);
  if (refused) throw new DraftRefused({again: refused}, id);
  if (code === 'PROTOCOL_QUESTION_LIMIT' && typeof details?.limit_until === 'string') {
    throw new DraftRefused({questionsUntil: details.limit_until}, id);
  }
  if (status === 409 && state?.draft?.status === 'running') throw new DraftRefused(null, id);
  throw new DraftRefused(named && state?.engine_problem ? state : 'notStarted', id);
}

/** `onRefusedAway` hears a refusal that comes when the screen that asked, and would say it, is gone. */
export function useStartDraft(
  projectId: string,
  onRefusedAway?: (error: Error) => void,
): UseMutationResult<ProtocolDraftState | null, Error, StartHow | void> {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const away = useRef(false);
  useEffect(() => {
    away.current = false;
    return () => {
      away.current = true;
    };
  }, []);
  return useMutation<ProtocolDraftState | null, Error, StartHow | void>({
    mutationFn: (how) => sendDraft(queryClient, projectId, user?.id, how || undefined),
    onError: (error) => {
      if (away.current) onRefusedAway?.(error);
    },
  });
}

/** Whether the page's last read of the protocol failed, and no other is on its way. It only looks: the page owns that read. */
export function useDocumentReadFailed(projectId: string): boolean {
  const queryClient = useQueryClient();
  const subscribe = useCallback((notify: () => void) => queryClient.getQueryCache().subscribe(notify), [queryClient]);
  return useSyncExternalStore(subscribe, () => {
    const read = queryClient.getQueryState(protocolKeys.document(projectId));
    return read?.status === 'error' && read.fetchStatus === 'idle';
  });
}

/** The version the project's last draft wrote, once it is done; it only looks at the cache, as `useDocumentReadFailed`. */
export function useFinishedDraft(projectId: string): number | null {
  const queryClient = useQueryClient();
  const subscribe = useCallback((notify: () => void) => queryClient.getQueryCache().subscribe(notify), [queryClient]);
  return useSyncExternalStore(subscribe, () => {
    const draft = queryClient.getQueryData<ProtocolDraftState>(protocolKeys.draft(projectId))?.draft;
    return draft?.status === 'done' ? (draft.version ?? null) : null;
  });
}

/** Whether an AI draft runs, as last read; it only looks at the cache, as `useDocumentReadFailed`. */
export function useDrafting(projectId: string): boolean {
  const queryClient = useQueryClient();
  const subscribe = useCallback((notify: () => void) => queryClient.getQueryCache().subscribe(notify), [queryClient]);
  return useSyncExternalStore(
    subscribe,
    () => queryClient.getQueryData<ProtocolDraftState>(protocolKeys.draft(projectId))?.draft?.status === 'running',
  );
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

/**
 * The sentence that took the place of the button that was `refused` takes its focus too, when the
 * button left it nowhere. Focus anywhere else is never moved.
 */
export function useRefusalFocus(line: RefObject<HTMLElement | null>, refused: boolean): void {
  useEffect(() => {
    if (refused && document.activeElement === document.body) line.current?.focus();
  }, [line, refused]);
}
