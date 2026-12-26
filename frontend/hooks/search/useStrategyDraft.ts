/**
 * The strategy being written, and its saving. What is not saved lives in
 * `stores/strategyDrafts`, so it outlives the view: coming back goes on from it.
 * One save runs at a time and sends the newest draft; one that fails while the
 * strategy is not on screen says so and leads back.
 */
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';
import {toast} from 'sonner';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isAnswerLost, strategySaveMessage} from '@/lib/search/searchErrors';
import {documentToSave, sameDocument, type StrategyDocument} from '@/lib/search/strategyDocument';
import {fetchStrategy, saveStrategy, type StrategyPageRead, type StrategyRead} from '@/services/strategyService';
import {forThisAccount} from '@/stores/protocolStartText';
import {
  notSavedToastId,
  patchStrategyDraft,
  strategySessionOf,
  useStrategySession,
  type StrategySession,
} from '@/stores/strategyDrafts';

const SAVE_DELAY_MS = 800;

export interface StrategyDraft {
  page: StrategyPageRead | undefined;
  /** Why the strategy could not be read. */
  loadError: Error | null;
  /** Reads the strategy and the searches list again. */
  reload(): void;
  /** `null`: nothing saved, or after `startOver`. */
  document: StrategyDocument | null;
  /**
   * Whether the draft took it: not before the read answered, nor during a conflict. `from` is the
   * version `next` was written over, when a newer one has arrived since: the
   * save then meets a conflict instead of replacing what was never seen.
   */
  edit(next: StrategyDocument, from?: StrategyRead | null): boolean;
  /** Drops the document; `saved` stays, and nothing is sent until the next edit. */
  startOver(): void;
  /**
   * The query box has a text the server refuses. `writtenOn` as `from` of `edit`:
   * the version the box holds, when a newer one has arrived since.
   */
  holdText(refused: boolean, writtenOn?: StrategyRead | null): void;
  /** Sends what is unsaved now, without the delay: the person is leaving the view. */
  flush(): void;
  /** The person chose to leave without saving: unmounting drops the draft, unless they edit again. */
  abandon(): void;
  /** The version this draft started from, with its query text. */
  saved: StrategyRead | null;
  state: 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict';
  /** Why the last save failed, while `state` is `failed`. */
  failure: unknown;
  conflict: StrategySession['conflict'];
  useTheirs(): void;
  retry(): void;
  /** An edit not saved, a refused text, or a conflict not answered. */
  unsaved: boolean;
  /** Nothing is unsaved that leaving the section would not send. */
  sentOnLeave: boolean;
  /** Grows when the document is replaced from outside its editor, which then starts again. */
  revision: number;
}

/** The newer of the cached strategy and one just answered: an older read never wins. */
function newer(cached: StrategyRead | null | undefined, next: StrategyRead | null): StrategyRead | null {
  return cached && (next === null || next.row_version < cached.row_version) ? cached : next;
}

/** Something is not saved and the strategy is not on screen: say why, and lead back to it. No error is a conflict. */
function tellLeft(projectId: string, error: unknown, openStrategy: () => void) {
  const lost = isAnswerLost(error);
  toast.error(t('strategy', lost ? 'leftMaybeNotSaved' : 'leftNotSaved'), {
    id: notSavedToastId(projectId),
    description: error ? strategySaveMessage(error) : t('strategy', 'leftConflict'),
    duration: Infinity,
    action: {
      label: t('strategy', 'openStrategy'),
      onClick: (event) => {
        // The page there may ask first: the message goes once the strategy is open.
        event.preventDefault();
        openStrategy();
      },
    },
  });
}

function isDirty({local, lost}: StrategySession): boolean {
  if (!local?.document) return false;
  return lost.length > 0 || local.base === null || !sameDocument(local.document, local.base.document);
}

/** Whether what is on screen is the server's: nothing typed here would be replaced. */
function followsServer(session: StrategySession, server: StrategyRead | null): boolean {
  const {local} = session;
  if (!local) return true;
  if (session.conflict || session.refused || isDirty(session)) return false;
  // After *Start over* the saved one stays away.
  if (!local.document && local.base) return false;
  return (server?.row_version ?? 0) > (local.base?.row_version ?? 0);
}

/** `enabled`: the strategy was opened in this visit; `visible`: it is on screen now. */
export function useStrategyDraft(projectId: string, enabled: boolean, visible: boolean): StrategyDraft {
  const queryClient = useQueryClient();
  const key = screeningKeys.strategy(projectId);
  const guardedNavigate = useGuardedNavigate();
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

  const session = useStrategySession(projectId);
  // The store is the truth the save loop reads, after an unmount too.
  const current = () => strategySessionOf(projectId);
  const patch = (change: Partial<StrategySession>) => patchStrategyDraft(projectId, change);
  /** *Leave without saving* was the answer: unmounting drops the draft. */
  const abandoned = useRef(false);
  const clearDelay = () => {
    const {timer} = current();
    if (timer === undefined) return;
    window.clearTimeout(timer);
    patch({timer: undefined});
  };
  /** Back to what the server holds. A save under way ends by itself, and a document it may hold stays known as ours. */
  const discard = () => {
    clearDelay();
    // Nothing of the person's is left unsaved.
    toast.dismiss(notSavedToastId(projectId));
    const {status, revision} = current();
    patch({
      local: null,
      refused: false,
      status: status === 'saving' ? 'saving' : 'idle',
      conflict: null,
      revision: revision + 1,
    });
  };

  const readSearchesAgain = () => void queryClient.invalidateQueries({queryKey: screeningKeys.searches(projectId)});
  const put = (strategy: StrategyRead | null) =>
    queryClient.setQueryData<StrategyPageRead>(
      key,
      (page) => page && {...page, strategy: strategy && newer(page.strategy, strategy)},
    );

  /**
   * Sends until nothing is left to send; a newer edit still in its delay sends
   * itself. Answers the error that stopped it, if one did. After a change of
   * account `forThisAccount` rejects, and nothing more happens.
   */
  const drain = async (): Promise<unknown> => {
    let goOn = true;
    while (goOn) {
      // A first read is let through: the page waits for it.
      if (queryClient.getQueryData(key)) await queryClient.cancelQueries({queryKey: key});
      const {local, conflict} = current();
      if (conflict || !local?.document || !isDirty(current())) {
        if (current().status === 'saving') patch({status: 'idle'});
        return;
      }
      const sent = documentToSave(local.document);
      const previousQuery = local.base?.query_text ?? '';
      patch({status: 'saving'});
      const result = await forThisAccount(
        saveStrategy(projectId, {row_version: local.base?.row_version ?? null, document: sent}),
      );
      // What is there now: edited since, started over, or discarded (`null`).
      const mine = current().local;
      const over = (base: StrategyRead | null) => mine && {document: mine.document, base};
      if (result.ok) {
        put(result.data);
        patch({local: over(result.data), status: 'idle', lost: []});
        // It said the opposite, and the strategy need not be opened for it to go.
        toast.dismiss(notSavedToastId(projectId));
        if (result.data.query_text !== previousQuery) readSearchesAgain();
        goOn = current().timer === undefined;
        continue;
      }
      const {error} = result;
      if (!(error instanceof ApiError) || error.status !== 409) {
        if (isAnswerLost(error)) patch({lost: [...current().lost, sent]});
        // Edited back to what is stored, or started over, meanwhile: nothing is left to say.
        if (!isDirty(current())) {
          patch({status: 'idle', failure: null});
          return;
        }
        patch({status: 'failed', failure: error});
        return error;
      }
      const failed = mine?.document ? 'failed' : 'idle';
      const stored = (error.details?.current ?? null) as StrategyRead | null;
      put(stored);
      readSearchesAgain();
      if (!stored) {
        // Nothing is stored: forget the version held, and read again.
        patch({local: over(null), status: failed, failure: error});
        void queryClient.invalidateQueries({queryKey: key});
        return error;
      }
      clearDelay();
      if (current().lost.some((document) => sameDocument(document, stored.document))) {
        // Our own save, whose answer was lost: the newer draft goes over it at once.
        patch({local: over(stored)});
        continue;
      }
      if (mine?.document?.mode === 'blocks' && !sameDocument(mine.document, sent)) {
        // Edited meanwhile, and only the server writes its query: asked again over the same
        // old version, the refusal brings the text of all the person has.
        continue;
      }
      // In text mode the draft may be ahead of what was sent, and it is what the person has.
      const yourQueryText =
        mine?.document?.mode === 'text' ? mine.document.query_text : String(error.details?.your_query_text ?? '');
      patch({status: 'idle', conflict: mine && {current: stored, yourQueryText}});
      return error;
    }
  };
  const tell = (error?: unknown) =>
    tellLeft(projectId, error, () => guardedNavigate(`/projects/${projectId}?tab=search&searchTab=strategy`));
  const save = useSingleFlightMutation({
    // Offline too the request is tried, and ends as a lost answer instead of waiting unsaid.
    networkMode: 'always',
    mutationFn: async () => {
      const error = await drain();
      const {local, conflict} = current();
      // Read from the store: this visit may be over, and a later one have the strategy on screen.
      if (error && !current().visible && (local?.document || conflict)) tell(error);
    },
  });

  const flush = () => {
    clearDelay();
    // A save under way, of an earlier visit too, sends this draft when it is answered.
    if (current().status === 'saving' || current().conflict || !isDirty(current())) return;
    if (save.mutate(undefined)) patch({status: 'saving'});
  };

  // Leaving the section, by Back too, sends what waits, unless the person chose to drop it.
  const leave = () => {
    const {local, refused, status, conflict} = current();
    // Nothing was written, or it went with its account.
    if (!local && !conflict) return;
    if (abandoned.current) return discard();
    // The refused text goes with its box.
    if (refused) patch({refused: false});
    if (conflict) tell();
    // Nothing of the person's is left to keep.
    else if (!local?.document || (status !== 'saving' && !isDirty(current()))) discard();
    else flush();
  };
  const latestLeave = useRef(leave);
  useEffect(() => {
    latestLeave.current = leave;
  });
  useEffect(() => () => latestLeave.current(), []);
  useEffect(() => {
    if (!visible) return undefined;
    patchStrategyDraft(projectId, {visible: true});
    // On screen again: the message that led here is answered.
    toast.dismiss(notSavedToastId(projectId));
    return () => {
      // Nothing is written back after a sign-out.
      if (strategySessionOf(projectId).visible) patchStrategyDraft(projectId, {visible: false});
    };
  }, [visible, projectId]);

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
    loadError: query.error,
    reload() {
      void query.refetch();
      readSearchesAgain();
    },
    document,
    edit(next, from) {
      if (!query.data || current().conflict) return false;
      abandoned.current = false;
      const {local, status} = current();
      const base = from !== undefined ? from : followsServer(current(), server) ? server : (local?.base ?? null);
      clearDelay();
      patch({
        local: {document: next, base},
        status: status === 'failed' ? 'idle' : status,
        timer: window.setTimeout(flush, SAVE_DELAY_MS),
      });
      return true;
    },
    startOver() {
      discard();
      patch({local: {document: null, base: saved}});
    },
    holdText(refused, writtenOn) {
      if (refused === current().refused) return;
      // The box keeps its text over the version it was written on, whatever is read meanwhile.
      const pinned = refused && followsServer(current(), server);
      const base = writtenOn !== undefined ? writtenOn : server;
      patch(pinned ? {refused, local: {document: base?.document ?? null, base}} : {refused});
    },
    flush,
    abandon() {
      abandoned.current = true;
    },
    saved,
    state,
    failure: state === 'failed' ? session.failure : null,
    conflict: session.conflict,
    useTheirs() {
      discard();
      readSearchesAgain();
    },
    retry() {
      abandoned.current = false;
      flush();
    },
    unsaved,
    sentOnLeave: (state === 'waiting' || state === 'saving') && !session.refused,
    revision: session.revision,
  };
}
