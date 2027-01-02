/** Article progress (R15): the stage of each article, and the caller's own
 * finish, instances and merged values; for whoever may start consensus, also
 * whether everybody has finished, and whether anybody else worked on it; for a
 * published assessment, how many required questions it left. The backend owns the merge and the form-run scoping. Throws; TanStack owns errors. */
import {apiClient} from '@/integrations/api';
import type {ReviewKind} from '@/lib/comparison/permissions';
import type {components} from '@/types/api/schema';

export type ArticleProgressRead = components['schemas']['ArticleProgressRead'];

export type ArticleProgressData = Pick<
  components['schemas']['ArticleProgressItemRead'],
  'stage' | 'finished_by_caller' | 'ready_to_compare' | 'others' | 'published_unanswered' | 'instances' | 'values'
>;

export function getArticleProgress(
  projectId: string,
  templateId: string,
  kind: ReviewKind,
): Promise<ArticleProgressRead> {
  return apiClient<ArticleProgressRead>(
    `/api/v1/projects/${projectId}/templates/${templateId}/article-progress?kind=${kind}`,
  );
}
