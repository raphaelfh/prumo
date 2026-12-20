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

export type StudyCreate = components['schemas']['StudyCreate'];
export type StudyReportWrite = components['schemas']['StudyReportWrite'];

/** A new study with its first reports, all or none. Manager only. */
export function postStudy(projectId: string, body: StudyCreate): Promise<ErrorResult<StudyRead>> {
  return toResult(() => apiClient<StudyRead>(base(projectId), {method: 'POST', body}), 'studiesService.postStudy');
}

/** Link one more report to a study. Manager only; 409 when it is already linked or the study has a primary. */
export function postStudyReport(
  projectId: string,
  studyId: string,
  body: StudyReportWrite,
): Promise<ErrorResult<StudyRead>> {
  return toResult(
    () => apiClient<StudyRead>(`${base(projectId)}/${studyId}/reports`, {method: 'POST', body}),
    'studiesService.postStudyReport',
  );
}

/** Reverse a link: the row stays in the history with who reversed it. Manager only. */
export function deleteStudyReport(
  projectId: string,
  studyId: string,
  articleId: string,
): Promise<ErrorResult<StudyRead>> {
  return toResult(
    () => apiClient<StudyRead>(`${base(projectId)}/${studyId}/reports/${articleId}`, {method: 'DELETE'}),
    'studiesService.deleteStudyReport',
  );
}
