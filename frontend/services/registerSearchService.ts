/**
 * The project's searches on ClinicalTrials.gov. Same contract as `searchService`:
 * `ErrorResult<T>`, never a throw. Concepts and words go in the body only.
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {localToday} from '@/lib/search/sources';
import type {SearchStarted} from '@/services/searchService';
import type {components} from '@/types/api/schema';

export type RegisterPick = components['schemas']['RegisterPick'];
export type RegisterCheck = components['schemas']['RegisterCheck'];
export type RegisterWordCount = components['schemas']['RegisterWordCount'];
type RegisterWordsRead = components['schemas']['RegisterWordsRead'];

const url = (projectId: string) => `/api/v1/projects/${projectId}/searches/clinicaltrials`;

export function checkRegisterSearch(projectId: string, pick: RegisterPick): Promise<ErrorResult<RegisterCheck>> {
  return toResult(
    () => apiClient<RegisterCheck>(`${url(projectId)}/check`, {method: 'POST', body: pick}),
    'registerSearchService.checkRegisterSearch',
  );
}

/** At most five words a call. */
export function countRegisterWords(projectId: string, words: string[]): Promise<ErrorResult<RegisterWordsRead>> {
  return toResult(
    () => apiClient<RegisterWordsRead>(`${url(projectId)}/words`, {method: 'POST', body: {words}}),
    'registerSearchService.countRegisterWords',
  );
}

export function runRegisterSearch(projectId: string, pick: RegisterPick): Promise<ErrorResult<SearchStarted>> {
  return toResult(
    () =>
      apiClient<SearchStarted>(url(projectId), {method: 'POST', body: {...pick, searched_on: localToday()}}),
    'registerSearchService.runRegisterSearch',
  );
}
