/** Per-article progress for the worklists and dashboards, via the article-progress API (R15).
 * The key keeps `userId`, so an identity change never serves another user's cache (R16).
 * R17: `isLoading` = enabled && isPending (a paused offline query stays pending while
 * TanStack's isLoading is false); a DISABLED query is `isUnavailable`, never loading.
 * Read again each time a surface opens (`staleTime: 0`): the person comes back from an article they just worked on.
 * A failed re-read keeps the last figures, so `isError` means "nothing to show". */
import {queryOptions, useQuery} from '@tanstack/react-query';

import type {ReviewKind} from '@/lib/comparison/permissions';
import {articleExtractionValuesKeys} from '@/lib/query-keys/extraction';
import {getArticleProgress, type ArticleProgressData} from '@/services/articleProgressService';

/** THE read behind the key, for the surfaces below and for "what is next" after a form is finished. */
export function articleProgressQuery(projectId: string, templateId: string, userId: string, kind: ReviewKind) {
  return queryOptions({
    queryKey: articleExtractionValuesKeys.byTemplate(projectId, templateId, userId, kind),
    staleTime: 0,
    queryFn: async (): Promise<Map<string, ArticleProgressData>> => {
      const read = await getArticleProgress(projectId, templateId, kind);
      const map = new Map<string, ArticleProgressData>();
      for (const {article_id, ...rest} of read.articles) map.set(article_id, rest);
      return map;
    },
  });
}

export function useArticleExtractionValues(
  projectId: string | null | undefined,
  templateId: string | null | undefined,
  userId: string | null | undefined,
  kind: ReviewKind = 'extraction',
) {
  const enabled = !!projectId && !!templateId && !!userId;
  const query = useQuery({
    ...articleProgressQuery(projectId ?? '', templateId ?? '', userId ?? '', kind),
    enabled,
  });

  return {
    valuesByArticle: query.data ?? new Map<string, ArticleProgressData>(),
    isLoading: enabled && query.isPending,
    isError: query.isError && query.data === undefined,
    isUnavailable: !enabled,
    refetch: query.refetch,
  };
}
