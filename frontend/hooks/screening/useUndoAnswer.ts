/** Takes back the caller's newest answer of a phase, which opens that record to them again. */
import {useMutation, useQueryClient} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {undoAnswer, type ScreeningUndo, type ScreeningUndoResult} from '@/services/screeningService';

export function useUndoAnswer(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<ScreeningUndoResult, Error, ScreeningUndo>({
    mutationKey: screeningKeys.answer(projectId),
    mutationFn: async (body) => {
      const result = await undoAnswer(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: ({assignment}) => {
      queryClient.setQueryData(screeningKeys.assignment(assignment.id), assignment);
    },
    // Returned: the next answer waits until the list says what stands now.
    onSettled: () => queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)}),
  });
}
