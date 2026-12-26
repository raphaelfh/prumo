/**
 * The writes of a PubMed search: check a query, run it, import again what a
 * search still lacks. Run and retry stay pending until the list is read again,
 * so a second press cannot make a second search.
 */
import {useMutation, useQueryClient} from '@tanstack/react-query';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import type {ErrorResult} from '@/lib/error-utils';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {
  checkPubmedQuery,
  retrySearchImport,
  runPubmedQuery,
  type PubmedCheckRead,
  type PubmedRun,
  type SearchStarted,
} from '@/services/searchService';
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

/** `onRefused` is told at once; the error itself shows once the list is read again. */
export function useSearchWrite<TInput>(
  projectId: string,
  write: (input: TInput) => Promise<ErrorResult<SearchStarted>>,
  onRefused?: (error: Error, input: TInput) => void,
) {
  const queryClient = useQueryClient();
  const trackSearch = usePubmedImportRuns((state) => state.trackSearch);
  return useSingleFlightMutation<SearchStarted, TInput>({
    mutationFn: (input) => unwrap(write(input)),
    // At hook level, so it lands even if the panel or the row is gone by then.
    onSuccess: ({sync_run_id, import_status}) => {
      if (sync_run_id && import_status !== 'failed') trackSearch(projectId, sync_run_id);
    },
    onError: onRefused,
    onSettled: () => invalidateScreening(queryClient, projectId),
  });
}

export function useRunPubmedQuery(projectId: string) {
  return useSearchWrite(projectId, (run: PubmedRun) => runPubmedQuery(projectId, run));
}

export function useRetrySearchImport(projectId: string) {
  return useSearchWrite(projectId, (searchId: string) => retrySearchImport(projectId, searchId));
}
