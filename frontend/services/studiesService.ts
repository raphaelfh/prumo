/**
 * Related publications: the project's studies, their links and overlap flags. Every call
 * routes through the typed client and returns `ErrorResult<T>`: never throws across the
 * boundary, never toasts. Writes are manager-only on the server (403 for every other member).
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type StudiesRead = components['schemas']['StudiesRead'];
export type StudyRead = components['schemas']['StudyRead'];
export type StudyReportRead = components['schemas']['StudyReportRead'];

const base = (projectId: string) => `/api/v1/projects/${projectId}/studies`;

/** Every study with all its links (reversed ones too) and the overlap flags; any project member. */
export function fetchStudies(projectId: string): Promise<ErrorResult<StudiesRead>> {
  return toResult(() => apiClient<StudiesRead>(base(projectId)), 'studiesService.fetchStudies');
}
