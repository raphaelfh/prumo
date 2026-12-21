/**
 * Runs the batch PDF upload: three files at a time through the existing
 * per-article path, one outcome per file, then one refresh of everything an
 * attached file changes (the files lists, the screening reads, the Articles
 * lists' PDF badge).
 */
import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {t} from '@/lib/copy';
import {articleKeys} from '@/lib/query-keys';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import type {UploadItem} from '@/lib/screening/batchAttach';
import {uploadBatch} from '@/services/batchAttachService';

export type FileOutcome = {state: 'uploading'} | {state: 'done'; parseQueued: boolean} | {state: 'failed'; message: string};

export function useBatchAttach(projectId: string) {
  const queryClient = useQueryClient();
  const [outcomes, setOutcomes] = useState<Record<string, FileOutcome>>({});
  const [running, setRunning] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const run = async (items: UploadItem[]) => {
    setRunning(true);
    setBatchError(null);
    const result = await uploadBatch({
      projectId,
      items,
      onOutcome: (id, outcome) =>
        setOutcomes((prev) => ({
          ...prev,
          [id]:
            outcome.state === 'failed'
              ? {state: 'failed', message: outcome.error.message || t('articles', 'errorUnknown')}
              : outcome,
        })),
      refresh: () =>
        Promise.all([
          invalidateScreening(queryClient, projectId),
          invalidateProjectArticles(queryClient, projectId),
          ...[...new Set(items.map((item) => item.articleId))].map((articleId) =>
            queryClient.invalidateQueries({queryKey: articleKeys.files(articleId)}),
          ),
        ]),
    });
    if (!result.ok) {
      setBatchError(`${t('screening', 'batchError')}: ${result.error.message || t('articles', 'errorUnknown')}`);
    }
    setRunning(false);
  };

  const reset = () => {
    setOutcomes({});
    setBatchError(null);
  };

  return {outcomes, running, batchError, run, reset};
}
