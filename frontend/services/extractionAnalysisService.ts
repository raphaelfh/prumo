/** The analysis dataset preview: published values mapped to analysis roles. Member read, nothing calculated. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ListScope} from '@/lib/scope';
import type {components} from '@/types/api/schema';

export type AnalysisPreview = components['schemas']['AnalysisPreviewRead'];
export type AnalysisRow = components['schemas']['AnalysisRowRead'];
export type AnalysisOmitted = components['schemas']['AnalysisOmittedRead'];

/** Rows of the finalized reports in `scope`; the server caps them and says so in `truncated`. */
export function getExtractionAnalysis(
  projectId: string,
  templateId: string,
  scope: ListScope,
): Promise<ErrorResult<AnalysisPreview>> {
  const query = new URLSearchParams({template_id: templateId, scope}).toString();
  return toResult(
    () => apiClient<AnalysisPreview>(`/api/v1/projects/${encodeURIComponent(projectId)}/extraction-analysis?${query}`),
    'extractionAnalysisService.getExtractionAnalysis',
  );
}
