/** The search strategy of a project. Same contract as `searchService`: `ErrorResult<T>`. */
import {ApiError, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type StrategyPageRead = components['schemas']['StrategyPageRead'];
export type StrategyRead = components['schemas']['StrategyRead'];
type MeshHeadingsRead = components['schemas']['MeshHeadingsRead'];
export type MeshHeadingRead = components['schemas']['MeshHeadingRead'];
type StrategySave = components['schemas']['StrategySave'];
type TermCountsRead = components['schemas']['TermCountsRead'];
export type TermCount = components['schemas']['TermCount'];
export type ConceptCounts = components['schemas']['ConceptCounts'];
export type ProtocolQueryRead = components['schemas']['ProtocolQueryRead'];
export type KnownArticlesRead = components['schemas']['KnownArticlesRead'];
type Term = components['schemas']['TermCountsRequest']['terms'][number];

const url = (projectId: string) => `/api/v1/projects/${projectId}/search-strategy`;

export function fetchStrategy(projectId: string): Promise<ErrorResult<StrategyPageRead>> {
  return toResult(() => apiClient<StrategyPageRead>(url(projectId)), 'strategyService.fetchStrategy');
}

/** Which query the protocol's search text holds, with the strategy it was saved from. */
export function fetchProtocolQuery(projectId: string): Promise<ErrorResult<ProtocolQueryRead>> {
  return toResult(
    () => apiClient<ProtocolQueryRead>(`${url(projectId)}/protocol`),
    'strategyService.fetchProtocolQuery',
  );
}

export function saveStrategy(projectId: string, body: StrategySave): Promise<ErrorResult<StrategyRead>> {
  return toResult(
    () => apiClient<StrategyRead>(url(projectId), {method: 'PUT', body}),
    'strategyService.saveStrategy',
    // The page shows a conflict. Its details hold both people's strategies, so it is never logged.
    (error) => error instanceof ApiError && error.status === 409,
  );
}

/* The text goes in the body, never in a URL of ours. */

/** PubMed's count of each term alone, at most five a call. */
export function countTerms(projectId: string, terms: Term[]): Promise<ErrorResult<TermCountsRead>> {
  return toResult(
    () => apiClient<TermCountsRead>(`${url(projectId)}/term-counts`, {method: 'POST', body: {terms}}),
    'strategyService.countTerms',
  );
}

/** PubMed's count of one concept of the saved strategy alone, and of its query without that concept. */
export function countConcept(
  projectId: string,
  strategyVersion: number,
  conceptId: string,
): Promise<ErrorResult<ConceptCounts>> {
  return toResult(
    () =>
      apiClient<ConceptCounts>(`${url(projectId)}/concept-counts`, {
        method: 'POST',
        body: {strategy_version: strategyVersion, concept_id: conceptId},
      }),
    'strategyService.countConcept',
  );
}

export function searchMeshHeadings(projectId: string, text: string): Promise<ErrorResult<MeshHeadingsRead>> {
  return toResult(
    () => apiClient<MeshHeadingsRead>(`${url(projectId)}/mesh/search`, {method: 'POST', body: {text}}),
    'strategyService.searchMeshHeadings',
  );
}

export function readMeshHeading(projectId: string, heading: string): Promise<ErrorResult<MeshHeadingRead>> {
  return toResult(
    () => apiClient<MeshHeadingRead>(`${url(projectId)}/mesh/heading`, {method: 'POST', body: {heading}}),
    'strategyService.readMeshHeading',
  );
}

/** Which known articles of the saved strategy its query finds. */
export function checkKnownArticles(projectId: string, strategyVersion: number): Promise<ErrorResult<KnownArticlesRead>> {
  return toResult(
    () =>
      apiClient<KnownArticlesRead>(`${url(projectId)}/known-articles`, {
        method: 'POST',
        body: {strategy_version: strategyVersion},
      }),
    'strategyService.checkKnownArticles',
  );
}
