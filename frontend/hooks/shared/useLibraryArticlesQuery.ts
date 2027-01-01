/**
 * The Articles page's list: its own projection, one cache entry
 * (`articleKeys.library`). Not `articleKeys.byProject`, which caches the
 * 5-column projection the extraction dashboards read.
 */
import {useQuery} from '@tanstack/react-query';

import {articleKeys} from '@/lib/query-keys';
import type {LibraryArticle} from '@/lib/libraryArticle';
import {loadProjectArticles} from '@/services/projectsService';

export function useLibraryArticlesQuery(projectId: string) {
  return useQuery<LibraryArticle[], Error>({
    queryKey: articleKeys.library(projectId),
    enabled: !!projectId,
    refetchOnMount: 'always',
    // `ArticlesList` recomputes the PDF badge in an effect keyed on the
    // `articles` reference, so an equal refetch must still yield a new array.
    structuralSharing: false,
    queryFn: async () => {
      const result = await loadProjectArticles(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
