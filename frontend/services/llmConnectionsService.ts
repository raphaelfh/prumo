/**
 * AI connections (spec §4): a user's own keys and hosts (`/me/connections`),
 * the registry read (`/me/providers`) and a project's shared keys
 * (`/projects/{id}/connections`). Every call routes through the typed
 * client and returns `ErrorResult<T>` — never throws, never toasts. The
 * read never carries key material (`has_api_key` only).
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type LlmConnectionRead = components['schemas']['LlmConnectionRead'];

const ME = '/api/v1/me/connections';
const projectConnectionsPath = (projectId: string): string =>
  `/api/v1/projects/${projectId}/connections`;

export function fetchMyConnections(): Promise<ErrorResult<LlmConnectionRead[]>> {
  return toResult(() => apiClient<LlmConnectionRead[]>(ME), 'llmConnectionsService.fetchMyConnections');
}

export function fetchProjectConnections(projectId: string): Promise<ErrorResult<LlmConnectionRead[]>> {
  return toResult(
    () => apiClient<LlmConnectionRead[]>(projectConnectionsPath(projectId)),
    'llmConnectionsService.fetchProjectConnections',
  );
}
export type ProviderRead = components['schemas']['ProviderRead'];
export type UserConnectionCreateRequest = components['schemas']['UserConnectionCreateRequest'];

export function fetchProviders(): Promise<ErrorResult<ProviderRead[]>> {
  return toResult(() => apiClient<ProviderRead[]>('/api/v1/me/providers'), 'llmConnectionsService.fetchProviders');
}

export type LlmConnectionVerifyResult = components['schemas']['LlmConnectionVerifyResult'];
export type LlmConnectionDeleteResult = components['schemas']['LlmConnectionDeleteResult'];

export function deleteMyConnection(id: string): Promise<ErrorResult<LlmConnectionDeleteResult>> {
  return toResult(
    () => apiClient<LlmConnectionDeleteResult>(`${ME}/${id}`, {method: 'DELETE'}),
    'llmConnectionsService.deleteMyConnection',
  );
}

export function verifyMyConnection(id: string): Promise<ErrorResult<LlmConnectionVerifyResult>> {
  return toResult(
    () => apiClient<LlmConnectionVerifyResult>(`${ME}/${id}/verify`, {method: 'POST'}),
    'llmConnectionsService.verifyMyConnection',
  );
}

export type ProjectConnectionCreateRequest = components['schemas']['ProjectConnectionCreateRequest'];

/**
 * What became of a new key: the company took it, could not be asked, or refused it, and then it is not kept
 * (`refusedKept`: it could not be removed again).
 */
export type AddedKey = 'works' | 'unchecked' | 'refused' | 'refusedKept';

/** Stores a key for the caller, or for a project, and asks its company about it once. */
export function addConnection(
  projectId: string | null,
  body: UserConnectionCreateRequest | ProjectConnectionCreateRequest,
): Promise<ErrorResult<AddedKey>> {
  const path = projectId === null ? ME : projectConnectionsPath(projectId);
  const where = 'llmConnectionsService.addConnection';
  return toResult(async () => {
    const {id} = await apiClient<LlmConnectionRead>(path, {method: 'POST', body});
    // It is stored by now: a check that fails to run is no failure to add it.
    const check = await toResult(() => apiClient<LlmConnectionVerifyResult>(`${path}/${id}/verify`, {method: 'POST'}), where);
    if (!check.ok) return 'unchecked';
    if (check.data.validation_status === 'ok') return 'works';
    if (check.data.error !== 'unauthorized') return 'unchecked';
    const removed = await toResult(() => apiClient<LlmConnectionDeleteResult>(`${path}/${id}`, {method: 'DELETE'}), where);
    return removed.ok ? 'refused' : 'refusedKept';
  }, where);
}

export function deleteProjectConnection(
  projectId: string,
  id: string,
): Promise<ErrorResult<LlmConnectionDeleteResult>> {
  return toResult(
    () => apiClient<LlmConnectionDeleteResult>(`${projectConnectionsPath(projectId)}/${id}`, {method: 'DELETE'}),
    'llmConnectionsService.deleteProjectConnection',
  );
}
