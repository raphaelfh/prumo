/**
 * The project's article list for Extraction, Quality, the run screens and
 * export: the ONE loader. Rows are one cache entry (`articleKeys.byProject`);
 * the review scope is a second (`screeningKeys.scope`); the list is their
 * intersection, in row order (`created_at` desc). `scope: null` means "not
 * resolved yet": the scope read is not requested and `data` stays undefined.
 */
import {useQuery} from '@tanstack/react-query';

import {t} from '@/lib/copy';
import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {ListScope} from '@/lib/scope';
import {fetchArticleScope, type ArticleScopeRead} from '@/services/articleScopeService';
import {fetchProjectArticles, type ArticleListItem} from '@/services/articlesService';

export function useProjectArticlesQuery(
  projectId: string,
  scope: ListScope | null,
  {enabled = true}: {enabled?: boolean} = {},
) {
  const rows = useQuery<ArticleListItem[], Error>({
    queryKey: articleKeys.byProject(projectId),
    enabled: enabled && !!projectId,
    // Replaces loaders that reloaded on every mount, and no article writer
    // (import, create, delete) invalidates this key: under the app's 5-minute
    // staleTime a remount would otherwise keep a pre-import or pre-delete list.
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchProjectArticles(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const ids = useQuery<ArticleScopeRead, Error>({
    queryKey: screeningKeys.scope(projectId, scope ?? 'all'),
    enabled: enabled && !!projectId && scope !== null,
    // Another reviewer's decision changes the scope.
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchArticleScope(projectId, scope ?? 'all');
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const inScope = scope !== null && ids.data ? new Set(ids.data.ids) : null;
  const data = rows.data && inScope ? rows.data.filter((a) => inScope.has(a.id)) : undefined;
  const isError = rows.isError || ids.isError;
  const isPending = data === undefined && !isError;
  return {
    data,
    isPending,
    isLoading: isPending && (rows.isFetching || ids.isFetching),
    isError,
    error: rows.error ?? ids.error,
    refetch: () => Promise.all([rows.refetch(), ...(scope === null ? [] : [ids.refetch()])]),
  };
}

/** What the run headers' article pager and ⌘K palette navigate by. */
export interface WorklistItem {
  id: string;
  title: string;
}

// `articles.title` is nullable in the schema. The pager and the palette both
// NAME the article they navigate to, so an untitled row gets the same
// placeholder the QA article table already shows it under.
const toWorklistItem = (a: ArticleListItem): WorklistItem => ({
  id: a.id,
  title: a.title ?? t('qa', 'untitledArticle'),
});

const EMPTY_WORKLIST: WorklistItem[] = [];

/**
 * The project's article worklist for both run screens and the QA tab, in the
 * order the article tables list it (`created_at` desc) — so "next article"
 * after finishing a form means the next row down.
 *
 * A failed read resolves to an empty list and never toasts: the worklist is
 * navigation garnish, and losing it must not disturb finishing a form — the
 * caller falls back to its end-of-queue destination and the header pager
 * (which self-guards below two articles) renders nothing. The error and the
 * loading flag are still exposed for a screen whose bootstrap reads the list;
 * `error` means "no list": a failed background refetch keeps the rows already
 * loaded and reports none.
 */
export function useProjectWorklist(projectId: string | undefined, scope: ListScope | null) {
  const query = useProjectArticlesQuery(projectId ?? '', scope);
  return {
    worklist: query.data ? query.data.map(toWorklistItem) : EMPTY_WORKLIST,
    isLoading: query.isLoading,
    error: query.data === undefined ? query.error : null,
  };
}
