/**
 * AI-suggested key terms: read, start, choose. With a record open every call goes to the record's own
 * address, which tells nothing before the person has answered it. Returns `ErrorResult<T>`; a refusal
 * (4xx) is a normal outcome and is not logged.
 */
import {ApiError, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

import {screeningAddress, type TermsAddress} from './keyTermsService';

export type TermSuggestionsRead = components['schemas']['TermSuggestionsRead'];
export type TermSuggestionRun = components['schemas']['TermSuggestionRunRead'];
export type SuggestedKeyTerm = components['schemas']['SuggestedKeyTerm'];
type TermSuggestionStart = components['schemas']['TermSuggestionStart'];
export type TermSuggestionChoice = components['schemas']['TermSuggestionChoice'];

const url = (at: TermsAddress) => `${screeningAddress(at)}/term-suggestions`;

const refused = (error: Error) => error instanceof ApiError && error.status >= 400 && error.status < 500;

export function fetchTermSuggestions(at: TermsAddress): Promise<ErrorResult<TermSuggestionsRead>> {
  return toResult(
    () => apiClient<TermSuggestionsRead>(url(at)),
    'termSuggestionsService.fetchTermSuggestions',
    refused,
  );
}

export function startTermSuggestions(
  at: TermsAddress,
  body: TermSuggestionStart,
): Promise<ErrorResult<TermSuggestionsRead>> {
  return toResult(
    () => apiClient<TermSuggestionsRead>(url(at), {method: 'POST', body}),
    'termSuggestionsService.startTermSuggestions',
    refused,
  );
}

export function chooseTermSuggestion(
  at: TermsAddress,
  runId: string,
  body: TermSuggestionChoice,
): Promise<ErrorResult<TermSuggestionsRead>> {
  return toResult(
    () => apiClient<TermSuggestionsRead>(`${url(at)}/${runId}/choices`, {method: 'POST', body}),
    'termSuggestionsService.chooseTermSuggestion',
    refused,
  );
}
