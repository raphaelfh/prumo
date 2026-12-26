/**
 * AI-suggested search terms: read, start, decide. Each returns `ErrorResult<T>`: no toast, no
 * throw. A refusal (4xx) is a normal outcome and is not logged.
 */
import {ApiError, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type SuggestionsRead = components['schemas']['SuggestionsRead'];
export type SuggestionRun = components['schemas']['SuggestionRunRead'];
export type SuggestionStart = components['schemas']['SuggestionStart'];
export type SuggestionDecision = components['schemas']['SuggestionDecision'];
export type Verdict = SuggestionDecision['verdict'];

const url = (projectId: string) => `/api/v1/projects/${projectId}/search-strategy/suggestions`;

const refused = (error: Error) => error instanceof ApiError && error.status >= 400 && error.status < 500;

export function fetchSuggestions(projectId: string): Promise<ErrorResult<SuggestionsRead>> {
  return toResult(() => apiClient<SuggestionsRead>(url(projectId)), 'suggestionService.fetchSuggestions', refused);
}

export function startSuggestion(projectId: string, body: SuggestionStart): Promise<ErrorResult<SuggestionsRead>> {
  return toResult(
    () => apiClient<SuggestionsRead>(url(projectId), {method: 'POST', body}),
    'suggestionService.startSuggestion',
    refused,
  );
}

export function decideSuggestions(
  projectId: string,
  runId: string,
  decisions: SuggestionDecision[],
): Promise<ErrorResult<SuggestionRun>> {
  return toResult(
    () => apiClient<SuggestionRun>(`${url(projectId)}/${runId}/decisions`, {method: 'POST', body: {decisions}}),
    'suggestionService.decideSuggestions',
    refused,
  );
}
