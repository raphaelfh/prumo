/** What a save of the strategy to the protocol carries, and why it can be off. */
import {hashKey} from '@tanstack/react-query';

import {
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  type Edits,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {sameQuery} from '@/lib/protocol/searchState';
import {documentToSave, type StrategyDocument} from '@/lib/search/strategyDocument';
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
const LIMIT_KEYS: ProtocolFieldKey[] = Object.values(LIMITS);

type LimitFields = NonNullable<StrategyRead['protocol_fields']>;

const storedLimit = (read: ProtocolRead, name: LimitName) => String(readValue(read.document, LIMITS[name]) ?? '');
/** None, null and blank are equal. */
const sameLimit = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim();

/** Whether the protocol holds this limit as the strategy writes it. */
function holdsLimit(read: ProtocolRead, name: LimitName, fields: LimitFields): boolean {
  return sameLimit(storedLimit(read, name), fields[name]);
}

/** The limits of a strategy with concepts that `read` holds as the strategy writes them. */
export function limitsHeld(read: ProtocolRead, {document, protocol_fields: fields}: StrategyRead): ProtocolFieldKey[] {
  if (document.mode !== 'blocks' || !fields) return [];
  return LIMIT_NAMES.filter((name) => holdsLimit(read, name, fields)).map((name) => LIMITS[name]);
}

export interface HandTyped {
  key: ProtocolFieldKey;
  stored: string;
  next: string;
}

/** Dates and languages a person typed in the protocol that this save would replace. `written`: what an earlier save wrote there. */
export function handTypedLimits(
  read: ProtocolRead,
  {document, protocol_fields: fields}: StrategyRead,
  written: ProtocolQueryRead['written'] | undefined,
): HandTyped[] {
  if (document.mode !== 'blocks' || !fields) return [];
  return LIMIT_NAMES.flatMap((name) => {
    const stored = storedLimit(read, name);
    const next = fields[name] ?? '';
    // The server leaves typed text where the strategy has no such limit.
    const asks = stored.trim() && next.trim() && !sameLimit(stored, next) && !sameLimit(stored, written?.[name]);
    return asks ? [{key: LIMITS[name], stored, next}] : [];
  });
}

/** Where the query goes in a text typed by hand; null: only where a query saved before stands. */
export type Placement = 'replace' | 'append' | null;

/** The server's `protocol_text_after` over a stored text that holds no query saved before. */
function textAfter(stored: string, query: string, placement: Placement): string {
  if (placement !== 'append' || !stored.trim()) return query;
  return `${stored}\n\nPubMed strategy:\n${query.replace(/^[\r\n]+|[\r\n]+$/g, '')}`;
}

/** What the strategy itself writes in this field over `stored`; null where a save takes the page's edit. */
export function writtenByStrategy(
  strategy: StrategyRead,
  key: ProtocolFieldKey,
  stored: string,
  placement: Placement,
): string | null {
  if (key === 'search_strategy') return textAfter(stored, strategy.query_text, placement);
  const name = LIMIT_NAMES.find((one) => LIMITS[one] === key);
  return name && strategy.document.mode === 'blocks' ? (strategy.protocol_fields?.[name] ?? '') : null;
}

/** The limits with their reasons: those of a strategy written as text are its note on limits. */
function limitsOf(document: StrategyDocument) {
  const stored = documentToSave(document);
  return stored.mode === 'blocks' ? stored.limits : stored.limits_note;
}

/** Whether two saved strategies would write the same: query text and limits with their reasons, never names or notes. */
export function sameSearch(a: StrategyRead, b: StrategyRead): boolean {
  return (
    a.document.mode === b.document.mode &&
    sameQuery(a.query_text, b.query_text) &&
    hashKey([limitsOf(a.document)]) === hashKey([limitsOf(b.document)])
  );
}

/** The fields a strategy of this mode fills by itself. */
export const filledBy = (mode: StrategyDocument['mode'] | undefined): ProtocolFieldKey[] =>
  mode === 'blocks' ? ['search_strategy', ...LIMIT_KEYS] : ['search_strategy'];

/** The edits a save from Search takes along. Not those of a field the server writes: it refuses them. */
export function searchEdits(edits: Edits, mode: StrategyDocument['mode'] | undefined): Edits {
  const filled = filledBy(mode);
  return Object.fromEntries(
    Object.entries(edits).filter(([name]) => {
      const key = name as ProtocolFieldKey;
      return !filled.includes(key) && PROTOCOL_FIELDS[key].section === 'searches';
    }),
  );
}

/** The first unsaved edit of a field the strategy itself fills: it would be written over. */
export function blockingEdit(edits: Edits, mode: StrategyDocument['mode'] | undefined): ProtocolFieldKey | null {
  return filledBy(mode).find((key) => key in edits) ?? null;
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
    Object.keys(searchEdits(edits, strategy.document.mode)).length === 0 &&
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
