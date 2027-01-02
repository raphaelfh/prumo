import {describe, expect, it} from 'vitest';

import type {ProtocolFieldKey} from './fields';
import {fieldTarget, type FieldTarget} from './fieldTarget';
import type {ProtocolView} from './view';

const TITLE = 'review_title';
const CRITERIA = 'picots.outcomes.inclusion';
const TEXT = 'search_strategy';
const QUERIES = 'protocol_metadata.database_queries';
const PANEL = [
  'protocol_metadata.databases',
  'protocol_metadata.search_date_from',
  'protocol_metadata.published_search_url',
] as const satisfies readonly ProtocolFieldKey[];

const VIEWS: ProtocolView[] = ['document', 'board', 'search'];
const BOTH = [false, true];

/** Every state: neither typed nor refused, then typed or refused; each without a strategy, then with one. */
type Row = [ProtocolView, ProtocolFieldKey, [FieldTarget, FieldTarget], [FieldTarget, FieldTarget]];
const IN_DOCUMENT = ['document', 'document'] as [FieldTarget, FieldTarget];
const ROWS: Row[] = [
  ...VIEWS.map((view): Row => [view, TITLE, IN_DOCUMENT, IN_DOCUMENT]),
  ['document', CRITERIA, IN_DOCUMENT, IN_DOCUMENT],
  ['board', CRITERIA, ['here', 'here'], ['here', 'here']],
  ['search', CRITERIA, IN_DOCUMENT, IN_DOCUMENT],
  ...VIEWS.map((view): Row => [view, TEXT, ['document', 'search'], IN_DOCUMENT]),
  // Its tabs are in the document alone.
  ...VIEWS.map((view): Row => [view, QUERIES, IN_DOCUMENT, IN_DOCUMENT]),
  ...VIEWS.flatMap((view) => PANEL.map((key): Row => [view, key, ['panel', 'panel'], IN_DOCUMENT])),
];
const CASES = ROWS.flatMap(([view, key, clean, typed]) =>
  BOTH.flatMap((typedOrRefused) =>
    BOTH.map((hasStrategy) => ({
      view,
      key,
      typedOrRefused,
      hasStrategy,
      target: (typedOrRefused ? typed : clean)[Number(hasStrategy)],
    })),
  ),
);

describe('fieldTarget', () => {
  it.each(CASES)(
    'from $view, $key, typed or refused $typedOrRefused, a strategy $hasStrategy: $target',
    ({key, target, ...at}) => {
      expect(fieldTarget(key, at)).toBe(target);
    },
  );
});
