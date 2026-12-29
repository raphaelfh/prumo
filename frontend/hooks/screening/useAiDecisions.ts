/**
 * AI only: letting the AI decide on the strength of a check, how far it is, and taking it back. How far it is
 * is for managers, and is read only where it shows; it is read again while the AI decides.
 */
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import {useViewActive} from '@/contexts/ViewActiveContext';
import {hasRandomCheck, putCheck} from '@/hooks/screening/useAiCheck';
import {isRefused, POLL_MS, readChoiceAgain, retryOnce} from '@/hooks/screening/useScreeningAi';
import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {t} from '@/lib/copy';
import {screeningKeys} from '@/lib/query-keys/screening';
import {isDeciding} from '@/lib/screening/aiDecides';
import {announce} from '@/lib/screening/announce';
import {
  acceptAiCheck,
  fetchAiDecisions,
  writeAiDecisions,
  type AiCheckAcceptance,
  type AiDecisionsChange,
  type ScreeningAiCheckRead,
  type ScreeningAiDecisionsRead,
} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

/** `isShown`: something on the screen says it. */
export function useAiDecisions(projectId: string, config: ScreeningConfigRead, isShown: boolean) {
  const isActive = useViewActive();
  const isOn = isShown && config.can_manage && hasRandomCheck(config);
  const {data} = useQuery({
    queryKey: screeningKeys.aiDecisions(projectId),
    enabled: isOn && isActive,
    refetchOnMount: 'always',
    retry: retryOnce,
    refetchInterval: ({state: {data: read, error}}) => (read && isDeciding(read) && !isRefused(error) ? POLL_MS : false),
    queryFn: async (): Promise<ScreeningAiDecisionsRead> => {
      const result = await fetchAiDecisions(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  return isOn ? data : undefined;
}

/** What a write answers is how it stands now. */
async function putDecisions(queryClient: QueryClient, projectId: string, read: ScreeningAiDecisionsRead) {
  const queryKey = screeningKeys.aiDecisions(projectId);
  // A read on its way is from before the write.
  await queryClient.cancelQueries({queryKey});
  queryClient.setQueryData(queryKey, read);
}

/** The figures the person read go with it: with other ones now the server refuses, and the new ones show. */
export function useAcceptAiCheck(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation<ScreeningAiCheckRead, AiCheckAcceptance>({
    mutationFn: async (acceptance) => {
      const result = await acceptAiCheck(projectId, acceptance);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: async (check, {expected: {exclude, include, person}}) => {
      await putCheck(queryClient, projectId, check);
      queryClient.setQueryData<ScreeningConfigRead>(
        screeningKeys.config(projectId),
        (config) => config && {...config, title_abstract_decides: 'ai_only'},
      );
      // Until the first read. The server goes through the answered ones too. The end is said even when it comes
      // before that read.
      await putDecisions(queryClient, projectId, {
        to_go: exclude + include + person + (check.result?.answered ?? 0),
        paused: false,
        stalled: false,
        excluded: 0,
        kept: 0,
        left_to_people: 0,
        not_covered: 0,
        take_back: {returned: 0, answered: 0, read_at_full_text: 0},
      });
      announce(t('screeningAiOnly', 'started'));
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
    },
    onError: () => {
      readChoiceAgain(queryClient, projectId);
      return queryClient.invalidateQueries({queryKey: screeningKeys.aiCheck(projectId)});
    },
  });
}

/** Go on after a stop, or take everything back. */
export function useWriteAiDecisions(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation<ScreeningAiDecisionsRead, AiDecisionsChange>({
    mutationFn: async (change) => {
      const result = await writeAiDecisions(projectId, change);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // Asked to go on, it is at work until a later read says that it still stands still.
    onSuccess: (read, {action}) =>
      putDecisions(queryClient, projectId, action === 'continue' ? {...read, stalled: false} : read),
    onSettled: (_read, error, {action}) => {
      if (action === 'continue' && !error) return;
      void queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
      void queryClient.invalidateQueries({queryKey: screeningKeys.aiCheck(projectId)});
    },
  });
}
