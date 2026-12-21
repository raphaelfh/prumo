import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ListScope} from '@/lib/scope';
import type {components} from '@/types/api/schema';

export type QualitySummaryRead = components['schemas']['QualitySummaryRead'];

/** The finalized consensus judgments of the reports in `scope`, for one template. 403 for a non-member. */
export function fetchQualitySummary(
  projectId: string,
  scope: ListScope,
  templateId: string | null,
): Promise<ErrorResult<QualitySummaryRead>> {
  const query = new URLSearchParams({scope});
  if (templateId) query.set('template_id', templateId);
  return toResult(
    () => apiClient<QualitySummaryRead>(`/api/v1/projects/${projectId}/quality/summary?${query.toString()}`),
    'qualitySummaryService.fetchQualitySummary',
  );
}
