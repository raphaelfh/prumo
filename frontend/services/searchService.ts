/**
 * The project's searches. Same contract as `screeningService`: `ErrorResult<T>`,
 * never a throw, never a toast.
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type SearchListRead = components['schemas']['SearchListRead'];
export type SearchRow = components['schemas']['SearchRow'];

export function fetchSearches(projectId: string): Promise<ErrorResult<SearchListRead>> {
  return toResult(
    () => apiClient<SearchListRead>(`/api/v1/projects/${projectId}/searches`),
    'searchService.fetchSearches',
  );
}
