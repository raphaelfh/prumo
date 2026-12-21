/**
 * An article's files (MAIN + supplements) via `GET /articles/{id}/files`.
 *
 * Shared by the document viewer (`useArticleDocuments`) and the full-text
 * record notice, so both read one cache entry. While any file's parse is still
 * running (`extraction_status === 'pending'`) the list polls.
 */
import { useQuery } from '@tanstack/react-query';

import { articleKeys } from '@/lib/query-keys';
import {
  listArticleFiles,
  type ArticleFileListItem,
} from '@/services/articleFilesService';

const FILES_STALE_MS = 60_000;
export const PENDING_POLL_MS = 4000;

export function useArticleFilesQuery(articleId: string | null | undefined) {
  return useQuery({
    queryKey: articleKeys.files(articleId ?? ''),
    enabled: Boolean(articleId),
    staleTime: FILES_STALE_MS,
    queryFn: () => listArticleFiles(articleId as string),
    refetchInterval: (query) => {
      const data = query.state.data as ArticleFileListItem[] | undefined;
      return data?.some((f) => f.extractionStatus === 'pending')
        ? PENDING_POLL_MS
        : false;
    },
  });
}
