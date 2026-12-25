/**
 * TanStack hooks for the PubMed import: the dry-run and start mutations, the
 * run read, and the two trackers the project view mounts (the dialog's run, and
 * the searches' imports). The run ids live in `usePubmedImportRuns`, so leaving
 * the tab or a tab-state change never stops the tracking. A finished run
 * refreshes the whole screening family (config, queue, PRISMA), because an
 * import changes every count they return.
 */
import {queryOptions, useMutation, useQueries, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {ApiError} from '@/integrations/api/client';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import type {ImportSearch} from '@/lib/search/sources';
import {
  dryRunPubmedImport,
  fetchImportRun,
  startPubmedImport,
  type ImportRunRead,
  type PubmedDryRunRead,
  type PubmedImportStarted,
} from '@/services/pubmedImportService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

const IMPORT_RUN_POLL_MS = 2000;
/** After a failed read: several live runs share the person's limit of reads a minute. */
const IMPORT_RUN_ERROR_POLL_MS = 10_000;

export function usePubmedDryRun(projectId: string) {
  return useMutation<PubmedDryRunRead, Error, string[]>({
    mutationFn: async (pmids) => {
      const result = await dryRunPubmedImport(projectId, pmids);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/**
 * No invalidation here: the queued run has written nothing yet. The run id is
 * recorded at hook level, so it lands even if the dialog unmounted meanwhile.
 */
export function useStartPubmedImport(projectId: string) {
  const track = usePubmedImportRuns((state) => state.track);
  return useSingleFlightMutation<PubmedImportStarted, {pmids: string[]; search: ImportSearch | null}>({
    mutationFn: async ({pmids, search}) => {
      const result = await startPubmedImport(projectId, pmids, search);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (started) => track(projectId, started.sync_run_id),
  });
}

/** The run the project is tracking, or null. */
export function useTrackedImportRunId(projectId: string): string | null {
  return usePubmedImportRuns((state) => state.runs[projectId]?.runId ?? null);
}

const isActive = (status: ImportRunRead['status'] | undefined) => status === 'pending' || status === 'running';
const isOver = (status: ImportRunRead['status'] | undefined) => status === 'completed' || status === 'failed';
/** A 404: the run will not come back. */
export const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

/** One run's read, polled until the run is over or gone. */
function importRunQuery(projectId: string, syncRunId: string) {
  return queryOptions({
    queryKey: screeningKeys.importRun(projectId, syncRunId),
    // Writes made elsewhere (a co-reviewer's decision, another session's
    // import) never reach this cache: under the app's 5-minute staleTime a remount would
    // otherwise keep a pre-import run and its counts.
    refetchOnMount: 'always',
    // A run that is gone will not come back: do not retry its 404.
    retry: (failures, error) => !isGone(error) && failures < 1,
    // A failed read (a deploy's 502, a 429) says nothing of the run: keep asking, more slowly,
    // or nothing would refresh the project when the import ends.
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      if (isOver(status) || isGone(q.state.error)) return false;
      if (q.state.error) return IMPORT_RUN_ERROR_POLL_MS;
      return isActive(status) ? IMPORT_RUN_POLL_MS : false;
    },
    queryFn: async (): Promise<ImportRunRead> => {
      const result = await fetchImportRun(projectId, syncRunId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useImportRun(projectId: string, syncRunId: string | null) {
  return useQuery({...importRunQuery(projectId, syncRunId ?? ''), enabled: Boolean(syncRunId)});
}

/**
 * Mounted once for the whole project view: polls the tracked run and, when it
 * ends (completed, or failed with its partial import kept), refreshes the
 * screening family and calls `onFinished` once per run.
 */
export function useImportRunTracker(projectId: string, onFinished: () => void) {
  const queryClient = useQueryClient();
  const tracked = usePubmedImportRuns((state) => state.runs[projectId]);
  const settle = usePubmedImportRuns((state) => state.settle);
  const runId = tracked?.runId ?? null;
  const query = useImportRun(projectId, runId);
  const status = query.data?.status;
  const ended = !tracked?.settled && isOver(status);
  useEffect(() => {
    if (!ended || !runId) return;
    settle(projectId, runId);
    void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
    onFinished();
  }, [ended, runId, projectId, settle, queryClient, onFinished]);
}

const NO_RUNS: readonly string[] = [];

/**
 * Mounted beside `useImportRunTracker`: polls every live search import of the
 * project. Each one that ends (completed, failed, or gone with a 404) leaves the
 * set, refreshes the screening family and calls `onFinished`.
 */
export function useSearchImportTracker(projectId: string, onFinished: () => void) {
  const queryClient = useQueryClient();
  const runIds = usePubmedImportRuns((state) => state.searchRuns[projectId] ?? NO_RUNS);
  const settleSearch = usePubmedImportRuns((state) => state.settleSearch);
  const ended = useQueries({
    queries: runIds.map((runId) => importRunQuery(projectId, runId)),
    combine: (results) =>
      runIds.filter((_, index) => isOver(results[index]?.data?.status) || isGone(results[index]?.error)),
  });
  useEffect(() => {
    for (const runId of ended) {
      settleSearch(projectId, runId);
      void invalidateScreening(queryClient, projectId);
      onFinished();
    }
  }, [ended, projectId, settleSearch, queryClient, onFinished]);
}
