/**
 * Who decides: the stored choices, what a changed choice would move, and the
 * save. A save settles by refetching the whole screening family, on a refusal
 * too: a 409 means the choices or the preview moved on the server.
 */
import {useMutation, useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import {putChangedOffer} from '@/hooks/screening/useScreeningAi';
import {screeningKeys} from '@/lib/query-keys/screening';
import {
  fetchScreeningPolicy,
  previewScreeningPolicy,
  setScreeningPolicy,
  type ScreeningConfigRead,
  type ScreeningPolicyChange,
  type ScreeningPolicyPreview,
  type ScreeningPolicyRead,
  type ScreeningPolicyWrite,
} from '@/services/screeningService';

export function useScreeningPolicy(projectId: string, isEnabled = true) {
  return useQuery({
    queryKey: screeningKeys.policy(projectId),
    enabled: isEnabled,
    // Another manager's save never reaches this cache.
    refetchOnMount: 'always',
    queryFn: async (): Promise<ScreeningPolicyRead> => {
      const result = await fetchScreeningPolicy(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** `null` asks nothing: there is no change to preview. */
export function useScreeningPolicyPreview(projectId: string, change: ScreeningPolicyChange | null) {
  return useQuery({
    queryKey: screeningKeys.policyPreview(projectId, change),
    enabled: change !== null,
    // Answers arrive all the time: a cached preview is never good enough to save on.
    staleTime: 0,
    queryFn: async (): Promise<ScreeningPolicyPreview> => {
      const result = await previewScreeningPolicy(projectId, change!);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

/** The config has the stored choice at once: what the AI showed under the last one goes with it. */
function putChoice(queryClient: QueryClient, projectId: string, {title_abstract: ta}: ScreeningPolicyRead): void {
  if (!ta) return;
  queryClient.setQueryData<ScreeningConfigRead>(
    screeningKeys.config(projectId),
    (config) =>
      config?.ai
        ? {
            ...config,
            title_abstract_decides: ta.decides,
            ai: {...config.ai, title_abstract: {...config.ai.title_abstract, match: ta.ai_match, shows: ta.match_shows}},
          }
        : config,
  );
}

export function useSetScreeningPolicy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<ScreeningPolicyRead, Error, ScreeningPolicyWrite>({
    mutationFn: async (body) => {
      const result = await setScreeningPolicy(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (read) => {
      queryClient.setQueryData(screeningKeys.policy(projectId), read);
      putChoice(queryClient, projectId, read);
      // A consent given with it is used up.
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiOffer(projectId)});
    },
    onError: (error) => putChangedOffer(queryClient, projectId, error),
    onSettled: () => {
      // Another choice ends what the AI decides by a check.
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiCheck(projectId)});
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
    },
  });
}
