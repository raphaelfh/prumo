/** What a save of the strategy to the protocol carries, and why it can be off. */
import {
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  type Edits,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {sameQuery} from '@/lib/protocol/searchState';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';

/** The fields a save from Search checks, and can be refused for. */
export const SEARCH_KEYS = PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].section === 'searches');

/** By their name in the strategy's `protocol_fields`, each with its field of the protocol. */
const LIMITS = {
  search_date_from: 'protocol_metadata.search_date_from',
  search_date_to: 'protocol_metadata.search_date_to',
  language_restrictions: 'protocol_metadata.language_restrictions',
} as const satisfies Record<string, ProtocolFieldKey>;

type LimitName = keyof typeof LIMITS;
const LIMIT_NAMES = Object.keys(LIMITS) as LimitName[];

/** The fields the server works out from a strategy with concepts. */
export const LIMIT_KEYS: ProtocolFieldKey[] = Object.values(LIMITS);

/** Whether the protocol holds this limit as the strategy writes it: none, null and blank are equal. */
function holdsLimit(read: ProtocolRead, name: LimitName, fields: NonNullable<StrategyRead['protocol_fields']>): boolean {
  return String(readValue(read.document, LIMITS[name]) ?? '').trim() === (fields[name] ?? '').trim();
}

/** The limits of a strategy with concepts that `read` holds as the strategy writes them. */
export function limitsHeld(read: ProtocolRead, {document, protocol_fields: fields}: StrategyRead): ProtocolFieldKey[] {
  if (document.mode !== 'blocks' || !fields) return [];
  return LIMIT_NAMES.filter((name) => holdsLimit(read, name, fields)).map((name) => LIMITS[name]);
}

/** The edits a save from Search takes along. Not the text: the server writes it. */
export function searchEdits(edits: Edits): Edits {
  return Object.fromEntries(
    Object.entries(edits).filter(
      ([key]) => key !== 'search_strategy' && PROTOCOL_FIELDS[key as ProtocolFieldKey].section === 'searches',
    ),
  );
}

/** The first unsaved edit of a field the strategy itself fills: it would be written over. */
export function blockingEdit(edits: Edits, mode: StrategyDocument['mode'] | undefined): ProtocolFieldKey | null {
  const filled: ProtocolFieldKey[] = mode === 'blocks' ? ['search_strategy', ...LIMIT_KEYS] : ['search_strategy'];
  return filled.find((key) => key in edits) ?? null;
}

/** In the order in which they are said. */
export type SaveOff =
  | 'unread'
  | 'reading'
  | 'unsaved'
  | 'conflict'
  | 'empty'
  | 'saving'
  | 'clash'
  | 'draft'
  | 'edits'
  | 'same';

interface SaveFacts {
  /** The comparison with the protocol failed. */
  unread: boolean;
  /** The query the protocol holds; undefined while it is read. */
  query: ProtocolQueryRead | undefined;
  /** The strategy has edits on their way, or refused. A conflict is said by itself. */
  unsaved: boolean;
  conflict: boolean;
  strategy: StrategyRead | null;
  /** The protocol is being saved. */
  saving: boolean;
  /** A field of the protocol waits for a choice. */
  clash: boolean;
  /** An AI draft of the protocol runs. */
  drafting: boolean;
  read: ProtocolRead;
  edits: Edits;
}

/** The query alone may be equal while a date is stale, or while no strategy was frozen with it. */
function nothingToSave({query, strategy, read, edits}: SaveFacts): boolean {
  if (!query || !strategy?.protocol_fields) return false;
  return (
    query.origin === 'saved' &&
    sameQuery(query.query_text ?? '', strategy.query_text) &&
    Object.keys(searchEdits(edits)).length === 0 &&
    (strategy.document.mode !== 'blocks' || limitsHeld(read, strategy).length === LIMIT_NAMES.length) &&
    query.strategy_version === strategy.row_version &&
    query.saved_at !== null
  );
}

export function whySaveIsOff(facts: SaveFacts): SaveOff | null {
  if (facts.unread) return 'unread';
  if (!facts.query) return 'reading';
  if (facts.unsaved) return 'unsaved';
  if (facts.conflict) return 'conflict';
  if (!facts.strategy?.query_text.trim()) return 'empty';
  if (facts.saving) return 'saving';
  if (facts.clash) return 'clash';
  if (facts.drafting) return 'draft';
  if (blockingEdit(facts.edits, facts.strategy.document.mode)) return 'edits';
  return nothingToSave(facts) ? 'same' : null;
}
