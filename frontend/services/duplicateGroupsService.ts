/**
 * The duplicate screen's reads and writes: the check, the waiting groups, the removed
 * records, and answer, Undo and Restore. Every function returns `ErrorResult<T>`;
 * `duplicatesErrorMessage` (`lib/duplicates/errors.ts`) words the `ApiError`.
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

type Schemas = components['schemas'];

export type DuplicateCheckRead = Schemas['DuplicateCheckRead'];
export type DuplicateStatusRead = Schemas['DuplicateStatusRead'];
export type DuplicateGroupsRead = Schemas['DuplicateGroupsRead'];
export type DuplicateGroupRead = Schemas['DuplicateGroupRead'];
export type DuplicateCopyRead = Schemas['DuplicateCopyRead'];
export type DuplicateRemovedRead = Schemas['DuplicateRemovedRead'];
export type DuplicateRemovedIdsRead = Schemas['DuplicateRemovedIdsRead'];
/** `confirmed` is sent only after `DUPLICATE_CONFIRM_NEEDED`, `chosen` only for articles a person selected. */
export type DuplicateAnswerCreate = Omit<Schemas['DuplicateAnswerCreate'], 'confirmed' | 'chosen'> & {
  confirmed?: string[];
  chosen?: string[];
};
export type DuplicateAnswerResult = Schemas['DuplicateAnswerResult'];
/** The `details` of a `DUPLICATE_CONFIRM_NEEDED`. */
export type DuplicateConfirmNeeded = Schemas['DuplicateConfirmNeeded'];
export type DuplicateUndoResult = Schemas['DuplicateUndoResult'];
export type DuplicateRestoreResult = Schemas['DuplicateRestoreResult'];

/**
 * Which page of groups: by position, or the one that starts at the group holding a record. `chosen` are articles a
 * person selected: they are read as one group, and nothing of it is stored before the answer.
 */
export type DuplicateGroupsRequest = {offset: number} | {article: string} | {chosen: readonly string[]};

export const GROUPS_PAGE = 20;
export const REMOVED_PAGE = 50;

function call<T>(projectId: string, path: string, name: string, body?: object): Promise<ErrorResult<T>> {
  return toResult(
    () =>
      apiClient<T>(
        `/api/v1/projects/${projectId}/duplicates${path}`,
        body === undefined ? undefined : {method: 'POST', body},
      ),
    `duplicateGroupsService.${name}`,
  );
}

export const fetchDuplicateStatus = (projectId: string) =>
  call<DuplicateStatusRead>(projectId, '/check', 'fetchDuplicateStatus');

/** Ask for a check of the whole project; it joins one already on its way. */
export function postDuplicateCheck(projectId: string): Promise<ErrorResult<DuplicateCheckRead>> {
  return toResult(
    () => apiClient<DuplicateCheckRead>(`/api/v1/projects/${projectId}/duplicates/check`, {method: 'POST'}),
    'duplicateGroupsService.postDuplicateCheck',
  );
}

export function fetchDuplicateGroups(projectId: string, request: DuplicateGroupsRequest) {
  const at = new URLSearchParams({limit: String(GROUPS_PAGE)});
  if ('chosen' in request) request.chosen.forEach((id) => at.append('chosen', id));
  else Object.entries(request).forEach(([name, value]) => at.set(name, String(value)));
  return call<DuplicateGroupsRead>(projectId, `/groups?${at}`, 'fetchDuplicateGroups');
}

export const fetchDuplicateRemoved = (projectId: string, offset: number) =>
  call<DuplicateRemovedRead>(projectId, `/removed?offset=${offset}&limit=${REMOVED_PAGE}`, 'fetchDuplicateRemoved');

export const fetchRemovedDuplicateIds = (projectId: string) =>
  call<DuplicateRemovedIdsRead>(projectId, '/removed/ids', 'fetchRemovedDuplicateIds');

export const postDuplicateAnswer = (projectId: string, body: DuplicateAnswerCreate) =>
  call<DuplicateAnswerResult>(projectId, '/answers', 'postDuplicateAnswer', body);

export const postDuplicateUndo = (projectId: string, verdictIds: string[]) =>
  call<DuplicateUndoResult>(projectId, '/undo', 'postDuplicateUndo', {verdict_ids: verdictIds});

export const postDuplicateRestore = (projectId: string, articleId: string) =>
  call<DuplicateRestoreResult>(projectId, '/restore', 'postDuplicateRestore', {article_id: articleId});
