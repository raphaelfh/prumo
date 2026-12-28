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
import {isLivePubmed, queryOnOffer, type QueryOnOffer} from '@/lib/search/queryOnOffer';
import {RunNotSent, runErrorMessage, type RunSource} from '@/lib/search/searchErrors';
import {
  checkPubmedQuery,
  retrySearchImport,
  runPubmedQuery,
  type PubmedCheckRead,
  type PubmedRun,
  type SearchStarted,
} from '@/services/searchService';
import type {StrategyRead} from '@/services/strategyService';
import {usePubmedImportRuns, type RunFrom} from '@/stores/pubmedImportRuns';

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
  /** Says how it ended once the component that sent it is gone, or its view hidden (`ViewActive`). `why` names no word of the search. */
  whenGone?: {source: RunSource; why: (error: Error, input: TInput) => string};
  /** A run of a source: one at a time in the project, whatever sent it. */
  run?: {source: RunSource; from: RunFrom};
}

/** What lands after the person changed is dropped: it was the earlier one's. */
const isStillTheirs = (signIn: unknown) => signIn === usePubmedImportRuns.getState().signIn;

/**
 * `told`: a toast already said how the last write ended, so the screen does not say it again: `error` is null.
 * `isBusy` counts a run sent by an earlier mount too; `isElsewhere` is true for that one alone.
 */
export function useSearchWrite<TInput>(
  projectId: string,
  write: (input: TInput) => Promise<ErrorResult<SearchStarted>>,
  {onRefused, whenGone, run}: SearchWriteEnds<TInput> = {},
) {
  const queryClient = useQueryClient();
  const trackSearch = usePubmedImportRuns((state) => state.trackSearch);
  const isUnderWay = usePubmedImportRuns(({underWay}) => !!run && underWay[projectId]?.[run.source] === run.from);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const seen = useViewActive();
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
    onSettled: async (started, error, input, signIn) => {
      const tell = () => {
        if (!whenGone || !isStillTheirs(signIn)) return;
        if (error) toastRunEnded(whenGone.source, whenGone.why(error, input));
        else if (started?.import_status === 'failed') toastRunEnded(whenGone.source, t('search', 'savedNotStarted'));
        else return;
        setTold(true);
      };
      const wasAway = away();
      if (wasAway) tell();
      // Nothing was sent, so nothing changed; and what the press read, or could not read, stays as it is.
      const isSent = !(error instanceof RunNotSent);
      if (isSent) await invalidateScreening(queryClient, projectId);
      // Only now: until the list was read again it does not show what the run saved.
      if (run && typeof signIn === 'number') usePubmedImportRuns.getState().endRun(projectId, run.source, signIn);
      // The screen says it only now: a person who left meanwhile did not read it.
      if (isSent && !wasAway && away()) tell();
    },
  });
  const mutate = (input: TInput, callbacks?: MutateOptions<SearchStarted, Error, TInput>) => {
    const {underWay, takeRun} = usePubmedImportRuns.getState();
    // Asked in the press itself: the screen may not show yet that one is under way.
    if (run && underWay[projectId]?.[run.source]) return false;
    const taken = mutation.mutate(input, callbacks);
    if (!taken) return false;
    if (run) takeRun(projectId, run.source, run.from);
    setTold(false);
    return true;
  };
  return {
    ...mutation,
    mutate,
    told,
    error: told ? null : mutation.error,
    isBusy: mutation.isBusy || isUnderWay,
    isElsewhere: isUnderWay && !mutation.isBusy,
  };
}

interface RowRun extends PubmedRun {
  /**
   * What PubMed's row stood on: the ids of its live PubMed runs and the strategy in Search. With it, the
   * press reads the protocol and the searches again and sends only when both still allow this run.
   */
  checked?: {seen: string[]; working: StrategyRead | null};
  /** Whose query it is, of a run of the row. */
  from?: QueryOnOffer['from'];
}

async function sendRun(
  client: QueryClient,
  projectId: string,
  {checked, from: _from, ...run}: RowRun,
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
    why = runErrorMessage,
    from = 'paste',
    onRefused,
  }: {why?: (error: Error, run: RowRun) => string; from?: 'paste' | 'plan'} & Pick<SearchWriteEnds<PubmedRun>, 'onRefused'> = {},
) {
  const client = useQueryClient();
  return useSearchWrite(projectId, (run: RowRun) => sendRun(client, projectId, run), {
    onRefused,
    whenGone: {source: 'pubmed', why},
    run: {source: 'pubmed', from},
  });
}

export function useRetrySearchImport(projectId: string) {
  return useSearchWrite(projectId, (searchId: string) => retrySearchImport(projectId, searchId));
}
