/**
 * Runs the batch PDF upload: three files at a time through the existing
 * per-article path, one outcome per file, then one refresh of everything an
 * attached file changes (the files lists, the screening reads, the Articles
 * lists' PDF badge).
 */
import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {t} from '@/lib/copy';
import {generateStorageKey} from '@/lib/file-validation';
import {articleKeys} from '@/lib/query-keys';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {BATCH_CONCURRENCY, runPool, type UploadItem} from '@/lib/screening/batchAttach';
import {uploadArticleFile} from '@/services/articlesService';

export type FileOutcome = {state: 'uploading'} | {state: 'done'} | {state: 'failed'; message: string};

export function useBatchAttach(projectId: string) {
  const queryClient = useQueryClient();
  const [outcomes, setOutcomes] = useState<Record<string, FileOutcome>>({});
  const [running, setRunning] = useState(false);

  const run = async (items: UploadItem[]) => {
    setRunning(true);
    await runPool(items, BATCH_CONCURRENCY, async (item) => {
      setOutcomes((prev) => ({...prev, [item.id]: {state: 'uploading'}}));
      const result = await uploadArticleFile({
        projectId,
        articleId: item.articleId,
        storageKey: generateStorageKey(projectId, item.articleId, item.file.name),
        file: item.file,
        role: item.role,
      });
      setOutcomes((prev) => ({
        ...prev,
        [item.id]: result.ok
          ? {state: 'done'}
          : {state: 'failed', message: result.error.message || t('articles', 'errorUnknown')},
      }));
    });
    await Promise.all([
      invalidateScreening(queryClient, projectId),
      invalidateProjectArticles(queryClient, projectId),
      ...[...new Set(items.map((item) => item.articleId))].map((articleId) =>
        queryClient.invalidateQueries({queryKey: articleKeys.files(articleId)}),
      ),
    ]);
    setRunning(false);
  };

  const reset = () => setOutcomes({});

  return {outcomes, running, run, reset};
}
