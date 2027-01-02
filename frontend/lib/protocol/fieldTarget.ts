import {columnOf} from '@/lib/protocol/criteria';
import {DATABASE_QUERIES, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import type {ProtocolView} from '@/lib/protocol/view';

/** Where a field is gone to: on the board as it stands, in the document, in the Search view, or in its panel. */
export type FieldTarget = 'here' | 'document' | 'search' | 'panel';

/**
 * The one rule of "Go to field". A value the person typed, or one the server refused, is always shown in
 * the document: it waits for the page's Save there.
 */
export function fieldTarget(
  key: ProtocolFieldKey,
  {view, typedOrRefused, hasStrategy}: {view: ProtocolView; typedOrRefused: boolean; hasStrategy: boolean},
): FieldTarget {
  if (view === 'board' && columnOf(key)) return 'here';
  // The queries by database stand in the tabs of the document's strategy, and nowhere else.
  if (PROTOCOL_FIELDS[key].section !== 'searches' || typedOrRefused || key === DATABASE_QUERIES) return 'document';
  if (key === 'search_strategy') return hasStrategy ? 'search' : 'document';
  return 'panel';
}
