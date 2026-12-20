/**
 * Reports chosen outside prumo: the preview of a selection and its write.
 * Every call routes through the typed client and returns `ErrorResult<T>`:
 * never throws across the boundary, never toasts. Writes are manager-only on
 * the server (403 for another member, 404 for an outsider).
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ExternalPreviewRead = components['schemas']['ExternalPreviewRead'];
export type ExternalSelectionWrite = components['schemas']['ExternalSelectionWrite'];
export type ExternalSelectionResult = components['schemas']['ExternalSelectionResult'];

const base = (projectId: string) => `/api/v1/projects/${projectId}/external-selection`;

/** Which of these reports a selection would add, flag or refuse. Writes nothing. */
export function previewExternalSelection(
  projectId: string,
  articleIds: string[],
): Promise<ErrorResult<ExternalPreviewRead>> {
  return toResult(
    () =>
      apiClient<ExternalPreviewRead>(`${base(projectId)}/preview`, {
        method: 'POST',
        body: {article_ids: articleIds},
      }),
    'externalSelectionService.previewExternalSelection',
  );
}

export function putExternalSelection(
  projectId: string,
  body: ExternalSelectionWrite,
): Promise<ErrorResult<ExternalSelectionResult>> {
  return toResult(
    () => apiClient<ExternalSelectionResult>(base(projectId), {method: 'PUT', body}),
    'externalSelectionService.putExternalSelection',
  );
}
