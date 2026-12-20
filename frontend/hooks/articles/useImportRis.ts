/**
 * The RIS import mutation. A batch that created at least one article
 * refreshes every article list of the project (`articleKeys.byProject` and
 * `articleKeys.library`) and every screening read (`screeningKeys.project`:
 * config, queue and PRISMA counts all change with the article set).
 */
import {useMutation, useQueryClient} from '@tanstack/react-query';

import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {importRisRecords, type RisArticleRecord, type RisImportResult} from '@/services/articleImportService';

export function useImportRis(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<RisImportResult, Error, RisArticleRecord[]>({
    mutationFn: async (records) => {
      const result = await importRisRecords(projectId, records);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (result) => {
      if (result.created === 0) return;
      void invalidateProjectArticles(queryClient, projectId);
      void invalidateScreening(queryClient, projectId);
    },
  });
}
