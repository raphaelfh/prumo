/**
 * The project's searches. Same contract as `screeningService`: `ErrorResult<T>`,
 * never a throw, never a toast.
 */

import {apiClient} from '@/integrations/api/client';
import {createOnce} from '@/integrations/api/repeat';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {localToday} from '@/lib/search/sources';
import type {components} from '@/types/api/schema';

export type SearchListRead = components['schemas']['SearchListRead'];
export type SearchRow = components['schemas']['SearchRow'];
export type PubmedCheckRead = components['schemas']['PubmedCheckRead'];
export type PubmedRecordsRead = components['schemas']['PubmedRecordsRead'];
export type RecordsOrder = components['schemas']['PubmedRecordsQuery']['order'];
export type SearchStarted = components['schemas']['SearchStarted'];
export type QueryWarning = components['schemas']['QueryWarning'];
export type SearchLog = components['schemas']['SearchLog'];
export type SearchCorrection = components['schemas']['SearchCorrection'];
type SearchRunRead = components['schemas']['SearchRunRead'];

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

/** Ten records of a query, in the order asked. The query goes in the body only, as in a check. */
export function readPubmedRecords(
  projectId: string,
  query: string,
  order: RecordsOrder,
  page: number,
): Promise<ErrorResult<PubmedRecordsRead>> {
  return toResult(
    () =>
      apiClient<PubmedRecordsRead>(`/api/v1/projects/${projectId}/searches/pubmed/records`, {
        method: 'POST',
        body: {query_text: query, order, page},
      }),
    'searchService.readPubmedRecords',
  );
}

/** `strategyVersion`: the saved strategy `query` is the text of, which the search then keeps. */
export interface PubmedRun {
  query: string;
  strategyVersion?: number;
}

export function runPubmedQuery(
  projectId: string,
  {query, strategyVersion}: PubmedRun,
): Promise<ErrorResult<SearchStarted>> {
  return toResult(
    () =>
      apiClient<SearchStarted>(`/api/v1/projects/${projectId}/searches/pubmed`, {
        method: 'POST',
        body: {query_text: query, searched_on: localToday(), strategy_version: strategyVersion},
      }),
    'searchService.runPubmedQuery',
  );
}

export function retrySearchImport(projectId: string, searchId: string): Promise<ErrorResult<SearchStarted>> {
  return toResult(
    () =>
      apiClient<SearchStarted>(`/api/v1/projects/${projectId}/searches/${searchId}/import`, {method: 'POST'}),
    'searchService.retrySearchImport',
  );
}

/** A search made elsewhere that brings no records. Sent again after a lost answer, it is stored once. */
export function logSearch(projectId: string, body: SearchLog): Promise<ErrorResult<SearchRunRead>> {
  return toResult(
    () =>
      createOnce<SearchRunRead>({projectId, search: body}, (requestId) => [
        `/api/v1/projects/${projectId}/searches`,
        {...body, request_id: requestId},
      ]),
    'searchService.logSearch',
  );
}

/** Changes the fields sent; the server keeps the old values. */
export function correctSearch(
  projectId: string,
  searchId: string,
  body: SearchCorrection,
): Promise<ErrorResult<SearchRunRead>> {
  return toResult(
    () => apiClient<SearchRunRead>(`/api/v1/projects/${projectId}/searches/${searchId}`, {method: 'PATCH', body}),
    'searchService.correctSearch',
  );
}

/** Takes the search out of the figures; its articles stay. */
export function withdrawSearch(projectId: string, searchId: string): Promise<ErrorResult<SearchRunRead>> {
  return toResult(
    () => apiClient<SearchRunRead>(`/api/v1/projects/${projectId}/searches/${searchId}/withdraw`, {method: 'POST'}),
    'searchService.withdrawSearch',
  );
}
