import {useQuery} from '@tanstack/react-query';

import {extractionKeys} from '@/lib/query-keys/extraction';
import type {ListScope} from '@/lib/scope';
import {type AnalysisPreview, getExtractionAnalysis} from '@/services/extractionAnalysisService';

/**
 * The analysis dataset of one template in one scope. Always refetched on mount:
 * finalizing a run or republishing the template moves it, and neither reaches this cache.
 */
export function useExtractionAnalysis(projectId: string, templateId: string | null, scope: ListScope) {
  return useQuery<AnalysisPreview, Error>({
    queryKey: extractionKeys.analysis(projectId, templateId ?? '', scope),
    enabled: Boolean(projectId) && Boolean(templateId),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (!templateId) throw new Error('analysis disabled');
      const result = await getExtractionAnalysis(projectId, templateId, scope);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
