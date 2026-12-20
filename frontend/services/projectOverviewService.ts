/** The project Overview read (roadmap spec 5.7). Typed client, `ErrorResult`, no toasts. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ProjectOverviewRead = components['schemas']['ProjectOverviewRead'];

/** Stage cards and the caller's next action. 403 for a non-member. */
export function fetchProjectOverview(projectId: string): Promise<ErrorResult<ProjectOverviewRead>> {
  return toResult(
    () => apiClient<ProjectOverviewRead>(`/api/v1/projects/${encodeURIComponent(projectId)}/overview`),
    'projectOverviewService.fetchProjectOverview',
  );
}
