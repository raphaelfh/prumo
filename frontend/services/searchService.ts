/**
 * The project's searches. Same contract as `screeningService`: `ErrorResult<T>`,
 * never a throw, never a toast.
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type SearchListRead = components['schemas']['SearchListRead'];
export type SearchRow = components['schemas']['SearchRow'];
export type PubmedCheckRead = components['schemas']['PubmedCheckRead'];
export type PubmedSearchStarted = components['schemas']['PubmedSearchStarted'];
export type QueryWarning = components['schemas']['QueryWarning'];

export function fetchSearches(projectId: string): Promise<ErrorResult<SearchListRead>> {
  return toResult(
    () => apiClient<SearchListRead>(`/api/v1/projects/${projectId}/searches`),
    'searchService.fetchSearches',
  );
}

/** The query goes in the body only: never in a URL or a log. */
export function checkPubmedQuery(projectId: string, query: string): Promise<ErrorResult<PubmedCheckRead>> {
  return toResult(
    () =>
      apiClient<PubmedCheckRead>(`/api/v1/projects/${projectId}/searches/pubmed/check`, {
        method: 'POST',
        body: {query_text: query},
      }),
    'searchService.checkPubmedQuery',
  );
}

export function runPubmedQuery(projectId: string, query: string): Promise<ErrorResult<PubmedSearchStarted>> {
  return toResult(
    () =>
      apiClient<PubmedSearchStarted>(`/api/v1/projects/${projectId}/searches/pubmed`, {
        method: 'POST',
        body: {query_text: query},
      }),
    'searchService.runPubmedQuery',
  );
}

export function retrySearchImport(projectId: string, searchId: string): Promise<ErrorResult<PubmedSearchStarted>> {
  return toResult(
    () =>
      apiClient<PubmedSearchStarted>(`/api/v1/projects/${projectId}/searches/${searchId}/import`, {method: 'POST'}),
    'searchService.retrySearchImport',
  );
}
