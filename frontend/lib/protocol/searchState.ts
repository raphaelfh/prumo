/** Whether the protocol's search text holds the working strategy. */
import type {ProtocolQueryRead} from '@/services/strategyService';

/** A query as the server writes it: without the line breaks around it. */
export const queryCore = (text: string) => text.replace(/^[\r\n]+|[\r\n]+$/g, '');

/** The server's `same_query`: the line breaks around a query are no part of it; other whitespace is. */
export function sameQuery(a: string, b: string): boolean {
  return queryCore(a) === queryCore(b);
}

/** `typed`: the protocol has a text in which no strategy of this project was found, whatever it says. */
export type SearchState = 'none' | 'typed' | 'same' | 'different';

export function searchState(read: ProtocolQueryRead, workingQuery: string): SearchState {
  if (read.origin !== 'saved') return read.origin;
  return sameQuery(read.query_text ?? '', workingQuery) ? 'same' : 'different';
}
