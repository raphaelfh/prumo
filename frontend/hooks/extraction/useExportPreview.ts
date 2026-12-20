import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {previewExport} from '@/services/extractionExportService';
import type {ExtractionExportPreview, ExtractionExportPreviewRequest} from '@/types/extraction-export';

/** What an export would include for `request`; null disables it. Always refetched: finalized runs change it. */
export function useExportPreview(projectId: string, request: ExtractionExportPreviewRequest | null) {
  return useQuery<ExtractionExportPreview, Error>({
    queryKey: screeningKeys.exportPreview(projectId, request),
    enabled: request !== null && !!projectId,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (request === null) throw new Error('export preview disabled');
      const result = await previewExport(projectId, request);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
