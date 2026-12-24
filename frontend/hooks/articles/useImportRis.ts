/**
 * The RIS import mutation, one file at a time, and how far it went. A run that
 * created an article, or that failed (the answer of a batch may be lost after the
 * server wrote it), refreshes every article list of the project
 * (`articleKeys.byProject` and `articleKeys.library`) and every screening read
 * (`screeningKeys.project`: config, queue and PRISMA counts all change with the
 * article set).
 */
import {useState} from 'react';
import {useMutation, useQueryClient} from '@tanstack/react-query';

import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {
  importRisFile,
  type RisFile,
  type RisImportOutcome,
  type RisImportProgress,
} from '@/services/articleImportService';

export function useImportRis(projectId: string) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<RisImportProgress | null>(null);
  const importFile = useMutation<RisImportOutcome, Error, {file: RisFile; from: RisImportProgress | null}>({
    mutationFn: async ({file, from}) => {
      if (from?.sha256 !== file.sha256) setProgress(null);
      const outcome = await importRisFile(projectId, file, from, setProgress);
      setProgress(outcome.progress);
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome.progress.created === 0 && !outcome.error) return;
      void invalidateProjectArticles(queryClient, projectId);
      void invalidateScreening(queryClient, projectId);
    },
  });
  return {importFile, progress};
}
