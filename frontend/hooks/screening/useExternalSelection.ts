/**
 * Reports chosen outside prumo. The selection and the preview of a pending
 * one sit under `screeningKeys.project`, so a write refreshes every screening
 * read (scope, PRISMA, previews, the selection itself); the project's article
 * lists refresh with it.
 */
import {useMutation, useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';

import type {ApiError} from '@/integrations/api/client';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';
import {
  fetchExternalSelection,
  MAX_EXTERNAL_SELECTION_IDS,
  previewExternalSelection,
  putExternalSelection,
  removeExternalSelections,
  type ExternalPreviewRead,
  type ExternalSelectionRead,
  type ExternalSelectionResult,
  type ExternalSelectionWrite,
} from '@/services/externalSelectionService';

/** The project's active external selection: every member reads it, only a manager gets the overlap flags. */
export function useExternalSelectionList(projectId: string) {
  return useQuery<ExternalSelectionRead, Error>({
    queryKey: screeningKeys.externalSelection(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchExternalSelection(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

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

/** A selection changed: every screening read (scope, PRISMA, previews, this list) and the article lists refetch. */
function refreshAfterWrite(queryClient: QueryClient, projectId: string) {
  return Promise.all([invalidateScreening(queryClient, projectId), invalidateProjectArticles(queryClient, projectId)]);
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
    onSettled: () => refreshAfterWrite(queryClient, projectId),
  });
}

/**
 * Remove selections in one request (all or none). Only a list above the
 * server's cap goes in several; each is atomic, and the refetch in
 * `onSettled` shows what is left after a failure.
 */
export function useRemoveExternalSelection(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, string[]>({
    mutationFn: async (articleIds) => {
      for (let start = 0; start < articleIds.length; start += MAX_EXTERNAL_SELECTION_IDS) {
        const result = await removeExternalSelections(
          projectId,
          articleIds.slice(start, start + MAX_EXTERNAL_SELECTION_IDS),
        );
        if (!result.ok) throw result.error;
      }
    },
    onSettled: () => refreshAfterWrite(queryClient, projectId),
  });
}
