/**
 * The AI pre-screen's state read and its three writes. The state is polled only while a run is
 * active; every write settles by refetching the screening family (the state, the config and every
 * list sit under `screeningKeys.project`), on success and on a refusal alike: a 409 means the
 * server's state moved. When a polled read sees the run end, the calibration is refetched too. Services return results; the hooks throw `result.error` so TanStack sees it.
 */
import {useMutation, useQuery, useQueryClient, type Query} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {
  cancelAiRun,
  fetchAiState,
  fetchCalibration,
  setAiVisibility,
  startAiPrescreen,
  type ScreeningAiRunRead,
  type ScreeningAiStateRead,
  type ScreeningCalibrationRead,
} from '@/services/screeningService';

export const AI_RUN_POLL_MS = 2000;

export function useAiState(projectId: string) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: screeningKeys.aiState(projectId),
    enabled: Boolean(projectId),
    // A run started or cancelled in another session never reaches this cache.
    refetchOnMount: 'always',
    refetchInterval: (query: Query<ScreeningAiStateRead>) =>
      !query.state.error && query.state.data?.run?.active ? AI_RUN_POLL_MS : false,
    queryFn: async (): Promise<ScreeningAiStateRead> => {
      const wasActive = queryClient.getQueryData<ScreeningAiStateRead>(screeningKeys.aiState(projectId))?.run?.active;
      const result = await fetchAiState(projectId);
      if (!result.ok) throw result.error;
      // The run just ended (this read is the one that saw it): the report and the PRISMA statement,
      // which read the calibration, are now stale. Fires on the transition only, never per poll.
      if (wasActive && !result.data.run?.active) {
        void queryClient.invalidateQueries({queryKey: screeningKeys.calibration(projectId)});
      }
      return result.data;
    },
  });
}

export function useCalibration(projectId: string) {
  return useQuery({
    queryKey: screeningKeys.calibration(projectId),
    enabled: Boolean(projectId),
    // A co-reviewer's decision made elsewhere moves the figures; never serve a remount from cache.
    refetchOnMount: 'always',
    queryFn: async (): Promise<ScreeningCalibrationRead> => {
      const result = await fetchCalibration(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

function useSettleProject(projectId: string) {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
}

export function useStartAiPrescreen(projectId: string) {
  const settle = useSettleProject(projectId);
  return useMutation<ScreeningAiStateRead, Error, void>({
    mutationFn: async () => {
      const result = await startAiPrescreen(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: settle,
  });
}

export function useCancelAiRun(projectId: string) {
  const settle = useSettleProject(projectId);
  return useMutation<ScreeningAiRunRead, Error, void>({
    mutationFn: async () => {
      const result = await cancelAiRun(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: settle,
  });
}

/** One-way: the UI only ever sends `true`; the server refuses `false` once it was on. */
export function useSetAiVisibility(projectId: string) {
  const settle = useSettleProject(projectId);
  return useMutation<ScreeningAiStateRead, Error, boolean>({
    mutationFn: async (aiVisible) => {
      const result = await setAiVisibility(projectId, aiVisible);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: settle,
  });
}
