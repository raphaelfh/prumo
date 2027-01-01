import type {QueryClient} from '@tanstack/react-query';

/**
 * TanStack Query key factory for article-scoped queries.
 */
export const articleKeys = {
  all: ['articles'] as const,
  byProject: (projectId: string, filters?: Record<string, unknown>) =>
    [...articleKeys.all, 'by-project', projectId, filters ?? null] as const,
  /** The Articles page's list projection; `byProject` caches a 5-column one, so never share the key. */
  library: (projectId: string) => [...articleKeys.all, 'library', projectId] as const,
  /** Columns that projection leaves out; under it, so what refetches the list refetches these. */
  libraryExtras: (projectId: string, columns: readonly string[]) =>
    [...articleKeys.library(projectId), 'extras', ...columns] as const,
  /** Whether the project already imported the file with this hash. */
  risSeen: (projectId: string, sha256: string) => [...articleKeys.all, 'ris-seen', projectId, sha256] as const,
  detail: (articleId: string) =>
    [...articleKeys.all, 'detail', articleId] as const,
  files: (articleId: string) =>
    [...articleKeys.all, 'files', articleId] as const,
  textBlocks: (articleFileId: string) =>
    [...articleKeys.all, 'text-blocks', articleFileId] as const,
  contentMarkdown: (articleId: string) =>
    [...articleKeys.all, 'content-markdown', articleId] as const,
} as const;

/** An article was created, imported, edited or deleted: refetch every list of the project's articles. */
export function invalidateProjectArticles(queryClient: QueryClient, projectId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({queryKey: articleKeys.byProject(projectId)}),
    queryClient.invalidateQueries({queryKey: articleKeys.library(projectId)}),
  ]).then(() => undefined);
}
