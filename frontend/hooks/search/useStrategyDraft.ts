/**
 * The strategy being written, and its saving. The draft lives in component
 * state only, never in the URL or a browser store. One save runs at a time and
 * sends the newest draft; a save under way finishes after the section is left.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isAnswerLost} from '@/lib/search/searchErrors';
import {documentToSave, sameDocument, type StrategyDocument} from '@/lib/search/strategyDocument';
import {fetchStrategy, saveStrategy, type StrategyPageRead, type StrategyRead} from '@/services/strategyService';

const SAVE_DELAY_MS = 800;

interface Conflict {
  current: StrategyRead;
  yourQueryText: string;
}

export interface StrategyDraft {
  page: StrategyPageRead | undefined;
  loadFailed: boolean;
  /** Reads the strategy and the searches list again. */
  reload(): void;
  /** `null`: nothing saved, or after `startOver`. */
  document: StrategyDocument | null;
  /**
   * Does nothing before the read answered, or during a conflict. `from` is the
   * version `next` was written over, when a newer one has arrived since: the
   * save then meets a conflict instead of replacing what was never seen.
   */
  edit(next: StrategyDocument, from?: StrategyRead | null): void;
  /** Drops the document; `saved` stays, and nothing is sent until the next edit. */
  startOver(): void;
  /** The query box has a text the server refuses. */
  holdText(refused: boolean): void;
  /** Sends what is unsaved now, without the delay: the person is leaving the view. */
  flush(): void;
  /** The version this draft started from, with its query text. */
  saved: StrategyRead | null;
  state: 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict';
  conflict: Conflict | null;
  useTheirs(): void;
  retry(): void;
  /** An edit not saved, a refused text, or a conflict not answered. */
  unsaved: boolean;
  /** Nothing is unsaved that leaving the section would not send. */
  sentOnLeave: boolean;
  /** Grows when the document is replaced from outside its editor, which then starts again. */
  revision: number;
}

interface Session {
  /** `null`: nothing was edited, and what the server holds is shown. */
  local: {document: StrategyDocument | null; base: StrategyRead | null} | null;
  refused: boolean;
  status: 'idle' | 'saving' | 'failed';
  conflict: Conflict | null;
  /** Documents sent whose answer never came: the server may hold one of them. */
  lost: StrategyDocument[];
  revision: number;
}

const EMPTY: Session = {local: null, refused: false, status: 'idle', conflict: null, lost: [], revision: 0};

/** The newer of the cached strategy and one just answered: an older read never wins. */
function newer(cached: StrategyRead | null | undefined, next: StrategyRead | null): StrategyRead | null {
  return cached && (next === null || next.row_version < cached.row_version) ? cached : next;
}

function isDirty({local, lost}: Session): boolean {
  if (!local?.document) return false;
  return lost.length > 0 || local.base === null || !sameDocument(local.document, local.base.document);
}

/** Whether what is on screen is the server's: nothing typed here would be replaced. */
function followsServer(session: Session, server: StrategyRead | null): boolean {
  const {local} = session;
  if (!local) return true;
  if (!local.document || session.conflict || isDirty(session)) return false;
  return (server?.row_version ?? 0) > (local.base?.row_version ?? 0);
}

export function useStrategyDraft(projectId: string, enabled: boolean): StrategyDraft {
  const queryClient = useQueryClient();
  const key = screeningKeys.strategy(projectId);
  const query = useQuery({
    queryKey: key,
    queryFn: async (): Promise<StrategyPageRead> => {
      const result = await fetchStrategy(projectId);
      if (!result.ok) throw result.error;
      const cached = queryClient.getQueryData<StrategyPageRead>(key);
      return {...result.data, strategy: newer(cached?.strategy, result.data.strategy)};
    },
    enabled,
    refetchOnMount: 'always',
  });

  // The ref is the truth the save loop reads, after an unmount too; the state renders it.
  const store = useRef(EMPTY);
  const [session, setSession] = useState(EMPTY);
  const patch = (change: Partial<Session>) => {
    store.current = {...store.current, ...change};
    setSession(store.current);
  };
  const timer = useRef<number | undefined>(undefined);
  const clearDelay = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };

  const readSearchesAgain = () => void queryClient.invalidateQueries({queryKey: screeningKeys.searches(projectId)});
  const put = (strategy: StrategyRead | null) =>
    queryClient.setQueryData<StrategyPageRead>(
      key,
      (page) => page && {...page, strategy: strategy && newer(page.strategy, strategy)},
    );

  /** Sends until nothing is left to send; a newer edit still in its delay sends itself. */
  const drain = async () => {
    let goOn = true;
    while (goOn) {
      const {local, conflict} = store.current;
      if (conflict || !local?.document || !isDirty(store.current)) return;
      const sent = documentToSave(local.document);
      const previousQuery = local.base?.query_text ?? '';
      patch({status: 'saving'});
      await queryClient.cancelQueries({queryKey: key});
      const result = await saveStrategy(projectId, {row_version: local.base?.row_version ?? null, document: sent});
      const draft = store.current.local?.document ?? null;
      if (result.ok) {
        put(result.data);
        patch({local: {document: draft, base: result.data}, status: 'idle', lost: []});
        if (result.data.query_text !== previousQuery) readSearchesAgain();
        goOn = timer.current === undefined;
        continue;
      }
      const {error} = result;
      if (!(error instanceof ApiError) || error.status !== 409) {
        patch({status: 'failed', lost: isAnswerLost(error) ? [...store.current.lost, sent] : store.current.lost});
        return;
      }
      const current = (error.details?.current ?? null) as StrategyRead | null;
      if (!current) {
        // Nothing is stored: forget the version held, and read again.
        put(null);
        patch({local: {document: draft, base: null}, status: 'failed'});
        void queryClient.invalidateQueries({queryKey: key});
        readSearchesAgain();
        return;
      }
      put(current);
      if (current.query_text !== previousQuery) readSearchesAgain();
      if (store.current.lost.some((document) => sameDocument(document, current.document))) {
        // Our own save, whose answer was lost: the newer draft goes over it at once.
        clearDelay();
        patch({local: {document: draft, base: current}});
        continue;
      }
      clearDelay();
      // In text mode the draft may be ahead of what was sent, and it is what the person has.
      const yourQueryText = draft?.mode === 'text' ? draft.query_text : String(error.details?.your_query_text ?? '');
      patch({status: 'idle', conflict: {current, yourQueryText}});
      return;
    }
  };
  const save = useSingleFlightMutation({mutationFn: drain});

  const flush = () => {
    clearDelay();
    if (!store.current.conflict && isDirty(store.current)) save.mutate(undefined);
  };

  // Leaving the section, by Back too, sends what waits.
  const latestFlush = useRef(flush);
  useEffect(() => {
    latestFlush.current = flush;
  });
  useEffect(() => () => latestFlush.current(), []);

  const server = query.data?.strategy ?? null;
  const following = followsServer(session, server);
  const document = following ? (server?.document ?? null) : (session.local?.document ?? null);
  const saved = following ? server : (session.local?.base ?? null);
  const dirty = !following && isDirty(session);
  const unsaved = dirty || session.refused || session.conflict !== null;
  const state = session.conflict
    ? 'conflict'
    : session.status !== 'idle'
      ? session.status
      : dirty
        ? 'waiting'
        : 'saved';

  return {
    page: query.data,
    loadFailed: query.isError,
    reload() {
      void query.refetch();
      readSearchesAgain();
    },
    document,
    edit(next, from) {
      if (!query.data || store.current.conflict) return;
      const base = followsServer(store.current, server)
        ? from !== undefined
          ? from
          : server
        : (store.current.local?.base ?? null);
      const {status} = store.current;
      patch({local: {document: next, base}, status: status === 'failed' ? 'idle' : status});
      clearDelay();
      timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
    },
    startOver() {
      clearDelay();
      patch({
        local: {document: null, base: saved},
        refused: false,
        status: 'idle',
        revision: store.current.revision + 1,
      });
    },
    holdText(refused) {
      if (refused !== store.current.refused) patch({refused});
    },
    flush,
    saved,
    state,
    conflict: session.conflict,
    useTheirs() {
      clearDelay();
      patch({...EMPTY, revision: store.current.revision + 1});
      readSearchesAgain();
    },
    retry() {
      patch({status: 'idle'});
      flush();
    },
    unsaved,
    sentOnLeave: (state === 'waiting' || state === 'saving') && !session.refused,
    revision: session.revision,
  };
}
