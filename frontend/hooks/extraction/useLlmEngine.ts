/** TanStack hooks for the project engine read and the viewer's own row (§4). */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {engineProblemOf} from '@/lib/ai/engineProblem';
import {projectKeys} from '@/lib/query-keys';
import {
  clearMyEngine,
  fetchLlmEngine,
  setLlmEngine,
  setMyEngine,
  type LlmEngineRead,
  type LlmEngineUpdateRequest,
  type UserEngineClearResult,
  type UserEngineUpdateRequest,
} from '@/services/llmEngineService';

const STALE_MS = 5 * 60_000;

export function useLlmEngine(projectId: string | null | undefined) {
  return useQuery({
    queryKey: projectKeys.llmEngine(projectId ?? ''),
    enabled: Boolean(projectId),
    // A missing key may be there by now: a colleague can add one for the project.
    staleTime: (query) => (engineProblemOf(query.state.data) ? 0 : STALE_MS),
    queryFn: async (): Promise<LlmEngineRead> => {
      const result = await fetchLlmEngine(projectId ?? '');
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** Manager write of the project default (§4): the response IS the fresh read. */
export function useSetLlmEngine(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<LlmEngineRead, Error, LlmEngineUpdateRequest>({
    mutationFn: async (body) => {
      const result = await setLlmEngine(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(projectKeys.llmEngine(projectId), data);
      void queryClient.invalidateQueries({queryKey: projectKeys.llmEngine(projectId)});
    },
  });
}

export function useSetMyEngine(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<LlmEngineRead, Error, UserEngineUpdateRequest>({
    mutationFn: async (body) => {
      const result = await setMyEngine(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (data) => {
      // The response IS the fresh read: land it synchronously, then reconcile.
      queryClient.setQueryData(projectKeys.llmEngine(projectId), data);
      void queryClient.invalidateQueries({queryKey: projectKeys.llmEngine(projectId)});
    },
  });
}

/** Drops the viewer's own row: the next run follows the project default. */
export function useClearMyEngine(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<UserEngineClearResult, Error, void>({
    mutationFn: async () => {
      const result = await clearMyEngine(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: () => void queryClient.invalidateQueries({queryKey: projectKeys.llmEngine(projectId)}),
  });
}
