import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import type {ListScope} from '@/lib/scope';
import {fetchArticleScope, type ArticleScopeRead} from '@/services/articleScopeService';

/** One cached scope read. Always refetched on mount: another reviewer's decision changes it. */
export function useArticleScopeQuery(projectId: string, scope: ListScope, {enabled = true}: {enabled?: boolean} = {}) {
  return useQuery<ArticleScopeRead, Error>({
    queryKey: screeningKeys.scope(projectId, scope),
    enabled: enabled && !!projectId,
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchArticleScope(projectId, scope);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
