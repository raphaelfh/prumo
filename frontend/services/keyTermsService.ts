/**
 * Key terms, at the address of a record or, on the home and the lists, of the project. What a person
 * may see, and what a colleague sees of a write, depends on that address: with a record open every
 * call goes to the record's own. Returns `ErrorResult<T>`.
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type KeyTermsRead = components['schemas']['KeyTermsRead'];
export type KeyTermRead = components['schemas']['KeyTermRead'];
export type HiddenKeyTerm = components['schemas']['HiddenKeyTerm'];
export type KeyTermAdd = components['schemas']['KeyTermAdd'];
export type KeyTermChange = components['schemas']['KeyTermUse'] | components['schemas']['KeyTermHide'];

export interface TermsAddress {
  projectId: string;
  /** Null where no record is open. */
  assignmentId: string | null;
}

export const screeningAddress = ({projectId, assignmentId}: TermsAddress) =>
  assignmentId === null
    ? `/api/v1/projects/${projectId}/screening`
    : `/api/v1/screening/assignments/${assignmentId}`;

const termsOf = (at: TermsAddress) => `${screeningAddress(at)}/terms`;

export function fetchKeyTerms(at: TermsAddress): Promise<ErrorResult<KeyTermsRead>> {
  return toResult(() => apiClient<KeyTermsRead>(termsOf(at)), 'keyTermsService.fetchKeyTerms');
}

/** The person's own word. Where they have it already the server answers with that one. */
export function addKeyTerm(at: TermsAddress, body: KeyTermAdd): Promise<ErrorResult<KeyTermRead>> {
  return toResult(
    () => apiClient<KeyTermRead>(termsOf(at), {method: 'POST', body}),
    'keyTermsService.addKeyTerm',
  );
}

/** Their own term out of use or back, or another's word hidden for them or shown again. */
export function changeKeyTerm(at: TermsAddress, body: KeyTermChange): Promise<ErrorResult<KeyTermsRead>> {
  return toResult(
    () => apiClient<KeyTermsRead>(`${termsOf(at)}/changes`, {method: 'POST', body}),
    'keyTermsService.changeKeyTerm',
  );
}
