/**
 * The protocol page's calls. Each returns `ErrorResult<T>`: no toast, no throw.
 * A refusal keeps its `ApiError`; `clashesOf` and `fieldErrorsOf` read it.
 */
import {ApiError, apiBlobClient, apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {
  isFieldKey,
  type ProtocolClash,
  type ProtocolFieldKey,
  type ProtocolRead,
  type ProtocolSave,
} from '@/lib/protocol/fields';
import type {components} from '@/types/api/schema';

export type ProtocolVersionPage = components['schemas']['ProtocolVersionPage'];
export type ProtocolVersionDetail = components['schemas']['ProtocolVersionDetail'];
export type ProtocolSearchSave = components['schemas']['ProtocolSearchSave'];
export type ProtocolMarkRequest = components['schemas']['ProtocolMarkRequest'];

const base = (projectId: string): string => `/api/v1/projects/${projectId}/protocol`;

export function fetchProtocol(projectId: string): Promise<ErrorResult<ProtocolRead>> {
  return toResult(() => apiClient<ProtocolRead>(base(projectId)), 'protocolService.fetchProtocol');
}

export function saveProtocol(projectId: string, body: ProtocolSave): Promise<ErrorResult<ProtocolRead>> {
  return toResult(
    () => apiClient<ProtocolRead>(base(projectId), {method: 'PATCH', body}),
    'protocolService.saveProtocol',
    savedByAnother,
  );
}

export function listProtocolVersions(
  projectId: string,
  before?: number,
): Promise<ErrorResult<ProtocolVersionPage>> {
  const query = before === undefined ? '' : `?before=${before}`;
  return toResult(
    () => apiClient<ProtocolVersionPage>(`${base(projectId)}/versions${query}`),
    'protocolService.listProtocolVersions',
  );
}

export function fetchProtocolVersion(projectId: string, number: number): Promise<ErrorResult<ProtocolVersionDetail>> {
  return toResult(
    () => apiClient<ProtocolVersionDetail>(`${base(projectId)}/versions/${number}`),
    'protocolService.fetchProtocolVersion',
  );
}

/** Records the type the person saw as chosen. Nothing is recorded if it changed meanwhile: the read says. */
export function confirmReviewType(projectId: string, seen: string): Promise<ErrorResult<ProtocolRead>> {
  return toResult(
    () => apiClient<ProtocolRead>(`${base(projectId)}/review-type/confirm`, {method: 'POST', body: {review_type: seen}}),
    'protocolService.confirmReviewType',
  );
}

/** `baseVersion` is the `base_version` of the read the page shows. */
export function restoreProtocolVersion(
  projectId: string,
  number: number,
  baseVersion: number,
): Promise<ErrorResult<ProtocolRead>> {
  return toResult(
    () => apiClient<ProtocolRead>(`${base(projectId)}/versions/${number}/restore`, {method: 'POST', body: {base_version: baseVersion}}),
    'protocolService.restoreProtocolVersion',
    savedByAnother,
  );
}

/** Marks the protocol as final, records an amendment or takes the mark back, naming what the person saw. */
export function markProtocol(projectId: string, body: ProtocolMarkRequest): Promise<ErrorResult<ProtocolRead>> {
  return toResult(
    () => apiClient<ProtocolRead>(`${base(projectId)}/marks`, {method: 'POST', body}),
    'protocolService.markProtocol',
    (error) => conflictOf(error) !== null,
  );
}

/** Writes the strategy, as saved under the version named, into the protocol, with the edits of its search fields. */
export function saveSearchToProtocol(projectId: string, body: ProtocolSearchSave): Promise<ErrorResult<ProtocolRead>> {
  return toResult(
    () => apiClient<ProtocolRead>(`${base(projectId)}/search`, {method: 'POST', body}),
    'protocolService.saveSearchToProtocol',
    (error) => conflictOf(error) !== null,
  );
}

/** The saved protocol as a Word file, with the name the server gives it. Given up after 60 seconds. */
export function downloadProtocolWord(projectId: string): Promise<ErrorResult<{blob: Blob; filename: string}>> {
  return toResult(
    async () => {
      const result = await apiBlobClient(`${base(projectId)}/word`, {signal: AbortSignal.timeout(60_000)}, 'protocol.docx');
      if (result.kind !== 'sync') throw new ApiError('INVALID_RESPONSE', 'The Word file is never queued', 202);
      return {blob: result.blob, filename: result.filename};
    },
    'protocolService.downloadProtocolWord',
    (error) => conflictOf(error) !== null,
  );
}

/** The code of a write refused with a 409, or null for any other outcome. */
export function conflictOf(error: Error): string | null {
  return error instanceof ApiError && error.status === 409 ? error.code : null;
}

/** The clashes of a save refused with 409 `FIELD_CLASH`, or null for any other outcome. */
export function clashesOf(error: Error): ProtocolClash[] | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'FIELD_CLASH') return null;
  return knownClashes(error);
}

function knownClashes({details}: ApiError): ProtocolClash[] {
  const clashes = details?.clashes;
  return Array.isArray(clashes) ? (clashes as ProtocolClash[]).filter((clash) => isFieldKey(clash.key)) : [];
}

/** What a refused search save says, by its code; null when it is none of the three. */
export function searchRefusalOf(
  error: Error,
):
  | {code: 'STRATEGY_CHANGED'}
  | {code: 'STRATEGY_TEXT_TYPED' | 'FIELD_CLASH'; base: number; clashes: ProtocolClash[]}
  | null {
  const code = conflictOf(error);
  if (code === 'STRATEGY_CHANGED') return {code};
  if ((code !== 'STRATEGY_TEXT_TYPED' && code !== 'FIELD_CLASH') || !(error instanceof ApiError)) return null;
  const seen = error.details?.base_version;
  return typeof seen === 'number' ? {code, base: seen, clashes: knownClashes(error)} : null;
}

/** A restore refused because the protocol changed since the page read it. */
export function isStale(error: Error): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'STALE_VERSION';
}

/** Somebody saved first: the page asks or reloads, so it is an answer and not a failure. */
const savedByAnother = (error: Error): boolean => clashesOf(error) !== null || isStale(error);

export interface FieldError {
  /** The longest known field the error's location starts with; null when it names none. */
  key: ProtocolFieldKey | null;
  message: string;
}

/** The per-field errors of a 422, or null for any other outcome. A list index lands on its list. */
export function fieldErrorsOf(error: Error): FieldError[] | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  const errors = error.details?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.map((entry: {loc?: unknown[]; msg?: string}) => {
    const parts = (entry.loc ?? []).map(String);
    const path = parts[0] === 'body' && parts[1] === 'fields' ? parts.slice(2) : [];
    let key: ProtocolFieldKey | null = null;
    for (let length = path.length; length > 0 && !key; length -= 1) {
      const candidate = path.slice(0, length).join('.');
      if (isFieldKey(candidate)) key = candidate;
    }
    return {key, message: entry.msg ?? ''};
  });
}
