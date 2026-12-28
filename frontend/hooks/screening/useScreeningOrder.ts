/**
 * The person's own sorting of the title/abstract records: the read, and the switch. Nobody else's is
 * ever read. What the switch changes shows at the next read of the records, so a save asks for it.
 */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchScreeningOrder, setScreeningOrder, type ScreeningOrderRead} from '@/services/screeningService';

/** `canReview`: the server refuses it to whoever answers nothing. */
export function useScreeningOrder(projectId: string, canReview: boolean) {
  return useQuery({
    queryKey: screeningKeys.order(projectId),
    enabled: canReview,
    // It is learned on the server, some time after the answer that made it due.
    refetchOnMount: 'always',
    queryFn: async (): Promise<ScreeningOrderRead> => {
      const result = await fetchScreeningOrder(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useSetScreeningOrder(projectId: string) {
  const queryClient = useQueryClient();
  const orderKey = screeningKeys.order(projectId);
  return useMutation<ScreeningOrderRead, Error, boolean>({
    mutationFn: async (isOn) => {
      const result = await setScreeningOrder(projectId, isOn);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // A read that began before the save was stored, or while it was, would put the old switch back.
    onMutate: () => queryClient.cancelQueries({queryKey: orderKey}),
    onSuccess: async (read) => {
      await queryClient.cancelQueries({queryKey: orderKey});
      queryClient.setQueryData(orderKey, read);
    },
    // The save may have arrived though its response did not.
    onError: () => void queryClient.invalidateQueries({queryKey: orderKey}),
    onSettled: () => void queryClient.invalidateQueries({queryKey: screeningKeys.records(projectId, 'title_abstract')}),
  });
}
