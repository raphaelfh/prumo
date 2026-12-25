/**
 * Correct and withdraw a logged search. Both stay pending until the list is read
 * again, so the row already says what changed when the dialog closes.
 */
import {useQueryClient} from '@tanstack/react-query';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {correctSearch, withdrawSearch, type SearchCorrection} from '@/services/searchService';

export function useCorrectSearch(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: async ({id, body}: {id: string; body: SearchCorrection}) => {
      const result = await correctSearch(projectId, id, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateScreening(queryClient, projectId),
  });
}

export function useWithdrawSearch(projectId: string) {
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: async (searchId: string) => {
      const result = await withdrawSearch(projectId, searchId);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateScreening(queryClient, projectId),
  });
}
