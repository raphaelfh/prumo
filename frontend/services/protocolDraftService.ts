/** The AI draft of a protocol: start one, read where it is. Each returns `ErrorResult<T>`: no toast, no throw. */
import {ApiError, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ProtocolDraftStart = components['schemas']['ProtocolDraftStart'];
export type ProtocolDraftState = components['schemas']['ProtocolDraftState'];
export type ProtocolDraft = components['schemas']['ProtocolDraftRead'];
export type ProtocolDraftAsk = components['schemas']['ProtocolDraftAsk'];
export type ProtocolDraftCandidate = components['schemas']['ProtocolDraftCandidate'];

const route = (projectId: string): string => `/api/v1/projects/${projectId}/protocol/draft`;

export function fetchDraft(projectId: string): Promise<ErrorResult<ProtocolDraftState>> {
  return toResult(() => apiClient<ProtocolDraftState>(route(projectId)), 'protocolDraftService.fetchDraft');
}

export function startDraft(projectId: string, body: ProtocolDraftStart): Promise<ErrorResult<ProtocolDraftState>> {
  return toResult(
    () => apiClient<ProtocolDraftState>(route(projectId), {method: 'POST', body}),
    'protocolDraftService.startDraft',
    // Refusals the page answers in words; unlogged, so nothing about the request is written down.
    (error) => error instanceof ApiError && [409, 422, 429].includes(error.status),
  );
}
