/**
 * The random check. While one is open it is read where it shows, and after each answer (the answer queue asks
 * for it). With none open the server goes through every text to say what it would draw: it is read only where
 * somebody looks, and no answer asks again.
 */
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {readChoiceAgain, retryOnce} from '@/hooks/screening/useScreeningAi';
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isOpen} from '@/lib/screening/aiOnly';
import {isCheckOpen} from '@/lib/screening/home';
import {
  fetchAiCheck,
  fetchAiMissed,
  writeAiCheck,
  type AiCheckChange,
  type ScreeningAiCheckRead,
  type ScreeningAiMissedRead,
} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

/** A colleague's answers move an open check too. */
const OPEN_READ_MS = 60_000;
const NONE_FRESH_MS = 60_000;

/** An older server has no such check, and is asked for none. */
export const hasRandomCheck = (config: ScreeningConfigRead): boolean =>
  config.ai?.title_abstract.checking !== undefined;

/** `isAsked`: it is drawn, or gives the order of the records. */
export function useAiCheck(projectId: string, config: ScreeningConfigRead, isAsked: boolean) {
  const queryClient = useQueryClient();
  const isActive = useViewActive();
  const checking = isCheckOpen(config);
  const isOn = isAsked && hasRandomCheck(config);
  const {data, isError, isLoading, refetch} = useQuery({
    queryKey: screeningKeys.aiCheck(projectId, checking),
    enabled: isOn && isActive,
    staleTime: checking ? 0 : NONE_FRESH_MS,
    ...(checking ? {refetchInterval: OPEN_READ_MS} : {gcTime: 0}),
    retry: retryOnce,
    queryFn: async (): Promise<ScreeningAiCheckRead> => {
      const result = await fetchAiCheck(projectId);
      if (!result.ok) throw result.error;
      // It started or ended elsewhere.
      if (isOpen(result.data) !== checking) readChoiceAgain(queryClient, projectId);
      return result.data;
    },
  });
  return {
    data: isOn ? data : undefined,
    /** The first one is on its way. */
    isLoading: isOn && isLoading,
    isMissing: isOn && isError && data === undefined,
    refetch,
  };
}

/** The reply is how the check stands now. The answer queue drops what the AI said as the setup changes. */
function putCheck(queryClient: QueryClient, projectId: string, check: ScreeningAiCheckRead) {
  const checking = isOpen(check);
  // First: the queue takes the draw from it.
  queryClient.setQueryData(screeningKeys.aiCheck(projectId, checking), check);
  queryClient.setQueryData<ScreeningConfigRead>(screeningKeys.config(projectId), (config) =>
    config?.ai ? {...config, ai: {...config.ai, title_abstract: {...config.ai.title_abstract, checking}}} : config,
  );
}

export function useWriteAiCheck(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation<ScreeningAiCheckRead, AiCheckChange>({
    mutationFn: async (change) => {
      const result = await writeAiCheck(projectId, change);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: async (check) => {
      // Reads on their way are from before the write.
      await Promise.all([
        queryClient.cancelQueries({queryKey: screeningKeys.aiCheck(projectId)}),
        queryClient.cancelQueries({queryKey: screeningKeys.config(projectId)}),
      ]);
      putCheck(queryClient, projectId, check);
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
    },
    onError: () => {
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiCheck(projectId)});
      readChoiceAgain(queryClient, projectId);
    },
  });
}

/** The records people kept and the AI would have dropped. Sending them marks them as seen, so they are asked for once. */
export function useAiMissed(projectId: string, checkId: string, isShown: boolean) {
  const isActive = useViewActive();
  return useQuery({
    queryKey: screeningKeys.aiMissed(projectId, checkId),
    enabled: isShown && isActive,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async (): Promise<ScreeningAiMissedRead[]> => {
      const result = await fetchAiMissed(projectId, checkId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
