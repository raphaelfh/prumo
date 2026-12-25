/**
 * The RIS import mutation, one file at a time, and how far it went. A run that
 * created an article, or that failed (the answer of a batch may be lost after the
 * server wrote it), refreshes every article list of the project
 * (`articleKeys.byProject` and `articleKeys.library`) and every screening read
 * (`screeningKeys.project`: config, queue and PRISMA counts all change with the
 * article set). A run that created nothing but belongs to a search refreshes the
 * screening reads alone: the PRISMA counts and the Methods facts count records by
 * search. Every run refreshes the check of its file (`articleKeys.risSeen`).
 */
import {useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';

import {useSingleFlightMutation} from '@/hooks/shared/useSingleFlightMutation';

import {articleKeys, invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import type {ImportSearch} from '@/lib/search/sources';
import {
  importRisFile,
  type RisFile,
  type RisImportOutcome,
  type RisImportProgress,
} from '@/services/articleImportService';

interface RisImportInput {
  file: RisFile;
  from: RisImportProgress | null;
  search: ImportSearch | null;
}

export function useImportRis(projectId: string) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<RisImportProgress | null>(null);
  const importFile = useSingleFlightMutation<RisImportOutcome, RisImportInput>({
    mutationFn: async ({file, from, search}) => {
      if (from?.sha256 !== file.sha256) setProgress(null);
      const outcome = await importRisFile(projectId, file, from, search, setProgress);
      setProgress(outcome.progress);
      return outcome;
    },
    onSuccess: ({progress: {created, search: joined}, error}, {file, search}) => {
      const wrote = created > 0 || error !== null;
      void queryClient.invalidateQueries({queryKey: articleKeys.risSeen(projectId, file.sha256)});
      if (wrote) void invalidateProjectArticles(queryClient, projectId);
      if (wrote || search || joined) void invalidateScreening(queryClient, projectId);
    },
  });
  return {importFile, progress};
}
