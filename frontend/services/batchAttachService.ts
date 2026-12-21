/**
 * Batch PDF upload IO: a bounded pool over the per-article upload, then one
 * refresh. Never throws: a throwing upload becomes that row's failure, and a
 * throw anywhere else (pool, refresh) becomes the returned `ErrorResult`, so the
 * caller always gets control back.
 */
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {generateStorageKey} from '@/lib/file-validation';
import {BATCH_CONCURRENCY, runPool, type UploadItem} from '@/lib/screening/batchAttach';
import {uploadArticleFile} from '@/services/articlesService';

export type RowOutcome =
  | {state: 'uploading'}
  | {state: 'done'; parseQueued: boolean}
  | {state: 'failed'; error: Error};

async function uploadRow(projectId: string, item: UploadItem): Promise<RowOutcome> {
  const attempt = await toResult(
    () =>
      uploadArticleFile({
        projectId,
        articleId: item.articleId,
        storageKey: generateStorageKey(projectId, item.articleId, item.file.name),
        file: item.file,
        role: item.role,
      }),
    'batchAttachService.uploadRow',
  );
  const result = attempt.ok ? attempt.data : attempt;
  return result.ok
    ? {state: 'done', parseQueued: result.data.parseQueued}
    : {state: 'failed', error: result.error};
}

export function uploadBatch(params: {
  projectId: string;
  items: UploadItem[];
  onOutcome: (id: string, outcome: RowOutcome) => void;
  refresh: () => Promise<unknown>;
}): Promise<ErrorResult<void>> {
  const {projectId, items, onOutcome, refresh} = params;
  return toResult(async () => {
    await runPool(items, BATCH_CONCURRENCY, async (item) => {
      onOutcome(item.id, {state: 'uploading'});
      onOutcome(item.id, await uploadRow(projectId, item));
    });
    await refresh();
  }, 'batchAttachService.uploadBatch');
}
