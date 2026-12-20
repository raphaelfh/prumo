/**
 * Reports chosen outside prumo. The preview of a pending selection and the
 * write both sit under `screeningKeys.project`, so a write refreshes every
 * screening read (scope, PRISMA, previews); the project's article lists
 * refresh with it.
 */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import type {ApiError} from '@/integrations/api/client';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {
  previewExternalSelection,
  putExternalSelection,
  type ExternalPreviewRead,
  type ExternalSelectionResult,
  type ExternalSelectionWrite,
} from '@/services/externalSelectionService';

/** What selecting these reports would do. Always refetched: another manager's write moves it. */
export function useExternalPreview(projectId: string, articleIds: string[]) {
  return useQuery<ExternalPreviewRead, Error>({
    queryKey: screeningKeys.externalPreview(projectId, articleIds),
    enabled: Boolean(projectId) && articleIds.length > 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await previewExternalSelection(projectId, articleIds);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

export function useSelectExternal(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<ExternalSelectionResult, ApiError, ExternalSelectionWrite>({
    mutationFn: async (body) => {
      const result = await putExternalSelection(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // A refusal means the reports moved under the caller: refetch on failure too.
    onSettled: () =>
      Promise.all([invalidateScreening(queryClient, projectId), invalidateProjectArticles(queryClient, projectId)]),
  });
}
