/**
 * The columns the article list leaves out (`loadArticleExtras`), by article id, for as long as
 * `columns` names any. While another column is added the values already read stay: a value is known
 * only where its key is present.
 */
import {keepPreviousData, useQuery} from '@tanstack/react-query';

import {articleKeys} from '@/lib/query-keys';
import type {ArticleExtraColumn, ArticleExtras} from '@/lib/libraryArticle';
import {loadArticleExtras} from '@/services/projectsService';

export function useArticleExtras(projectId: string, columns: readonly ArticleExtraColumn[]) {
  return useQuery<ReadonlyMap<string, ArticleExtras>, Error>({
    queryKey: articleKeys.libraryExtras(projectId, columns),
    enabled: columns.length > 0,
    placeholderData: keepPreviousData,
    // A Map: structural sharing would compare it as an opaque object.
    structuralSharing: false,
    queryFn: async () => {
      const result = await loadArticleExtras(projectId, columns);
      if (!result.ok) throw result.error;
      return new Map(result.data.map((row) => [row.id, row]));
    },
  });
}
