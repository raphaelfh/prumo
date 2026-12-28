/**
 * Key terms beside a screening record. Every call goes to the record's own address: what a person
 * may see, and what a colleague sees of a write, depends on that record. Returns `ErrorResult<T>`.
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type KeyTermsRead = components['schemas']['KeyTermsRead'];
export type KeyTermRead = components['schemas']['KeyTermRead'];
export type KeyTermAdd = components['schemas']['KeyTermAdd'];
type KeyTermUse = components['schemas']['KeyTermUse'];

const addressOf = (assignmentId: string) => `/api/v1/screening/assignments/${assignmentId}/terms`;

export function fetchKeyTerms(assignmentId: string): Promise<ErrorResult<KeyTermsRead>> {
  return toResult(() => apiClient<KeyTermsRead>(addressOf(assignmentId)), 'keyTermsService.fetchKeyTerms');
}

/** The person's own word. Where they have it already the server answers with that one. */
export function addKeyTerm(assignmentId: string, body: KeyTermAdd): Promise<ErrorResult<KeyTermRead>> {
  return toResult(
    () => apiClient<KeyTermRead>(addressOf(assignmentId), {method: 'POST', body}),
    'keyTermsService.addKeyTerm',
  );
}

export function removeKeyTerm(assignmentId: string, termId: string): Promise<ErrorResult<KeyTermsRead>> {
  const body: KeyTermUse = {kind: 'removed', term_id: termId};
  return toResult(
    () => apiClient<KeyTermsRead>(`${addressOf(assignmentId)}/changes`, {method: 'POST', body}),
    'keyTermsService.removeKeyTerm',
  );
}
