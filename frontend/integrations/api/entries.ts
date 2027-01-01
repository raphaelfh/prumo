/**
 * Creates one entry of a repeating section, with its singleton children, in one transaction. Only the
 * server may do it: it records the key value as the person's decision.
 */
import {createOnce} from '@/integrations/api/repeat';
import type {components} from '@/types/api/schema';

export type EntryCreateRequest = Omit<components['schemas']['EntryCreateRequest'], 'requestId'>;
export type EntryCreateResponse = components['schemas']['EntryCreateResponse'];

export const createEntry = (entry: EntryCreateRequest): Promise<EntryCreateResponse> =>
  createOnce<EntryCreateResponse>({entry}, (requestId) => ['/api/v1/extraction/instances', {...entry, requestId}]);
