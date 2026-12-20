/** The review-scope read (spec §5.3). Typed client, `ErrorResult`, no toasts. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ListScope} from '@/lib/scope';
import type {components} from '@/types/api/schema';

export type ArticleScopeRead = components['schemas']['ArticleScopeRead'];

export function fetchArticleScope(projectId: string, scope: ListScope): Promise<ErrorResult<ArticleScopeRead>> {
  return toResult(
    () => apiClient<ArticleScopeRead>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/articles/scope?scope=${scope}`),
    'articleScopeService.fetchArticleScope',
  );
}
