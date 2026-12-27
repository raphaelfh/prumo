/**
 * The writes of a PubMed search: check a query, run it, import again what a
 * search still lacks. Run and retry stay pending until the list is read again,
 * so a second press cannot make a second search.
 */
import {useMutation, useQueryClient, type MutateOptions, type QueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {readAgain} from '@/hooks/search/useFreshSources';
import {toastRunEnded} from '@/hooks/search/useHeldRun';
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import type {ErrorResult} from '@/lib/error-utils';
import {t} from '@/lib/copy';
import {sameQuery} from '@/lib/protocol/searchState';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {isLivePubmed, queryOnOffer} from '@/lib/search/queryOnOffer';
import {RunNotSent, searchErrorMessage, type RunSource} from '@/lib/search/searchErrors';
import {
  checkPubmedQuery,
  retrySearchImport,
  runPubmedQuery,
  type PubmedCheckRead,
  type PubmedRun,
  type SearchStarted,
} from '@/services/searchService';
import type {StrategyRead} from '@/services/strategyService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

export async function unwrap<T>(answer: Promise<ErrorResult<T>>): Promise<T> {
  const result = await answer;
  if (!result.ok) throw result.error;
  return result.data;
}

export function useCheckPubmedQuery(projectId: string) {
  return useMutation<PubmedCheckRead, Error, string>({
    mutationFn: (query) => unwrap(checkPubmedQuery(projectId, query)),
  });
}

interface SearchWriteEnds<TInput> {
  /** Told at once; the error itself shows once the list is read again. */
  onRefused?: (error: Error, input: TInput) => void;
  /** Says how it ended once the component that sent it is gone, or not on screen. `why` names no word of the search. */
  whenGone?: {source: RunSource; why: (error: Error) => string};
  /** False while the component is kept, hidden by its page: nobody reads there how the write ends. A hidden `ViewActive` counts the same. */
  visible?: boolean;
}

/** What lands after the person changed is dropped: it was the earlier one's. */
const isStillTheirs = (signIn: unknown) => signIn === usePubmedImportRuns.getState().signIn;

/** `told`: a toast already said how the last write ended, so the screen does not say it again: `error` is null. */
export function useSearchWrite<TInput>(
  projectId: string,
  write: (input: TInput) => Promise<ErrorResult<SearchStarted>>,
  {onRefused, whenGone, visible = true}: SearchWriteEnds<TInput> = {},
) {
  const queryClient = useQueryClient();
  const trackSearch = usePubmedImportRuns((state) => state.trackSearch);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const active = useViewActive();
  const seen = visible && active;
  const onScreen = useRef(seen);
  useEffect(() => {
    onScreen.current = seen;
  }, [seen]);
  const away = () => gone.current || !onScreen.current;
  const [told, setTold] = useState(false);
  const mutation = useSingleFlightMutation<SearchStarted, TInput>({
    onMutate: () => usePubmedImportRuns.getState().signIn,
    mutationFn: (input) => unwrap(write(input)),
    // At hook level, so it lands even if the panel or the row is gone by then.
    onSuccess: ({sync_run_id, import_status}, _input, signIn) => {
      if (isStillTheirs(signIn) && sync_run_id && import_status !== 'failed') trackSearch(projectId, sync_run_id);
    },
    onError: (error, input, signIn) => {
      if (isStillTheirs(signIn)) onRefused?.(error, input);
    },
    onSettled: async (started, error, _input, signIn) => {
      const tell = () => {
        if (!whenGone || !isStillTheirs(signIn)) return;
        if (error) toastRunEnded(whenGone.source, whenGone.why(error));
        else if (started?.import_status === 'failed') toastRunEnded(whenGone.source, t('search', 'savedNotStarted'));
        else return;
        setTold(true);
      };
      const wasAway = away();
      if (wasAway) tell();
      // Nothing was sent, so nothing changed; and what the press read, or could not read, stays as it is.
      if (error instanceof RunNotSent) return;
      await invalidateScreening(queryClient, projectId);
      // The screen says it only now: a person who left meanwhile did not read it.
      if (!wasAway && away()) tell();
    },
  });
  const mutate = (input: TInput, callbacks?: MutateOptions<SearchStarted, Error, TInput>) => {
    const taken = mutation.mutate(input, callbacks);
    if (taken) setTold(false);
    return taken;
  };
  return {...mutation, mutate, told, error: told ? null : mutation.error};
}

interface RowRun extends PubmedRun {
  /**
   * What PubMed's row stood on: the ids of its live PubMed runs and the strategy in Search. With it, the
   * press reads the protocol and the searches again and sends only when both still allow this run.
   */
  checked?: {seen: string[]; working: StrategyRead | null};
}

async function sendRun(
  client: QueryClient,
  projectId: string,
  {checked, ...run}: RowRun,
): Promise<ErrorResult<SearchStarted>> {
  if (!checked) return runPubmedQuery(projectId, run);
  const now = await readAgain(client, projectId).catch(() => null);
  if (!now) return {ok: false, error: new RunNotSent('unread')};
  const offer = queryOnOffer(now.read, checked.working);
  if (!offer || !sameQuery(offer.query, run.query)) return {ok: false, error: new RunNotSent('query')};
  if (now.searches.some((row) => isLivePubmed(row) && !checked.seen.includes(row.id))) {
    return {ok: false, error: new RunNotSent('ran')};
  }
  return runPubmedQuery(projectId, {query: run.query, strategyVersion: offer.version});
}

/** `why`: the reason a run was refused, in the words the screen uses. */
export function useRunPubmedQuery(
  projectId: string,
  {
    why = searchErrorMessage,
    onRefused,
    visible,
  }: {why?: (error: Error) => string} & Pick<SearchWriteEnds<PubmedRun>, 'onRefused' | 'visible'> = {},
) {
  const client = useQueryClient();
  return useSearchWrite(projectId, (run: RowRun) => sendRun(client, projectId, run), {
    onRefused,
    whenGone: {source: 'pubmed', why},
    visible,
  });
}

export function useRetrySearchImport(projectId: string) {
  return useSearchWrite(projectId, (searchId: string) => retrySearchImport(projectId, searchId));
}
