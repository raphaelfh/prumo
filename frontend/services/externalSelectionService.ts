/**
 * Reports chosen outside prumo: the selection, its preview, its write and its removal.
 * Every call routes through the typed client and returns `ErrorResult<T>`:
 * never throws across the boundary, never toasts. Writes are manager-only on
 * the server (403 for another member, 404 for an outsider).
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ExternalSelectionRead = components['schemas']['ExternalSelectionRead'];
export type ExternalPreviewRead = components['schemas']['ExternalPreviewRead'];
export type ExternalSelectionWrite = components['schemas']['ExternalSelectionWrite'];
export type ExternalSelectionRemoved = components['schemas']['ExternalSelectionRemoved'];
export type ExternalSelectionResult = components['schemas']['ExternalSelectionResult'];

/** The most reports one preview, write or removal request carries; the server answers 422 above it. */
export const MAX_EXTERNAL_SELECTION_IDS = 5000;

const base = (projectId: string) => `/api/v1/projects/${projectId}/external-selection`;

/** The active selection. The overlap flag is for managers only: it is null for everyone else. */
export function fetchExternalSelection(projectId: string): Promise<ErrorResult<ExternalSelectionRead>> {
  return toResult(
    () => apiClient<ExternalSelectionRead>(base(projectId)),
    'externalSelectionService.fetchExternalSelection',
  );
}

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

/** Remove these selections (soft), all or none: the report leaves the external scope and an overlap is resolved. */
export function removeExternalSelections(
  projectId: string,
  articleIds: string[],
): Promise<ErrorResult<ExternalSelectionRemoved>> {
  return toResult(
    () => apiClient<ExternalSelectionRemoved>(base(projectId), {method: 'DELETE', body: {article_ids: articleIds}}),
    'externalSelectionService.removeExternalSelections',
  );
}
