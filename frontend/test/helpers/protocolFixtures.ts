/**
 * Fixtures for the protocol page: a complete `ProtocolRead`, one sample value per field, and a fake
 * server that answers the five routes by the SAME rule as the real one (`_merge` in
 * `backend/app/services/protocol_page_service.py`), written here from the Python and not from the
 * frontend's own code: a wrong base or a missing `keep` then fails a test instead of passing it.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';

import {http, HttpResponse} from 'msw';

import {firstBlank} from '@/lib/protocol/blanks';
import {
  PROTOCOL_FIELDS,
  REVIEW_PHASES,
  type FieldValue,
  type ProtocolClash,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolNeed,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {sameQuery} from '@/lib/protocol/searchState';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';

type Flat = Record<string, FieldValue>;

const SLOTS = ['population', 'index_models', 'comparator_models', 'outcomes', 'timing', 'setting_and_intended_use'];
const stage = (over: Record<string, string> = {}) =>
  Object.fromEntries(REVIEW_PHASES.map((phase) => [phase, over[phase] ?? 'not_started']));

const keys = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];

function emptyOf(key: ProtocolFieldKey): FieldValue {
  switch (PROTOCOL_FIELDS[key].control) {
    case 'tags':
    case 'criteria':
      return [];
    case 'switch':
      return key === 'picots_enabled';
    case 'reviewType':
      return null;
    case 'stage':
      return stage();
    case 'queries':
      return {};
    default:
      return '';
  }
}

/** A distinct, non-empty value for a field, different from what the fixture read holds. */
export function sampleValue(key: ProtocolFieldKey): FieldValue {
  switch (PROTOCOL_FIELDS[key].control) {
    case 'tags':
    case 'criteria':
      return [`${key} one`, `${key} two`, `${key} three`];
    case 'switch':
      return key !== 'picots_enabled';
    case 'reviewType':
      return 'diagnostic';
    case 'status':
      return 'ongoing';
    case 'stage':
      return stage({pilot: 'completed', searching: 'started'});
    case 'queries':
      return {
        Embase: {query: `'text of ${key}':ti,ab,kw`, state: 'converted', base: 'f1'},
        CINAHL: {query: `TI text of ${key}`, state: 'written', base: ''},
      };
    case 'email':
      return 'ana@example.org';
    case 'url':
      return 'https://example.org/protocol';
    case 'date':
      return '2024-01-05';
    default:
      return `Text of ${key}`;
  }
}

/** Nests flat dotted keys into the document's shape. */
export function nest(values: Flat): ProtocolDocument {
  const root: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const parts = key.split('.');
    const leaf = parts.pop() as string;
    let node = root;
    for (const part of parts) node = (node[part] ??= {}) as Record<string, unknown>;
    node[leaf] = value;
  }
  return root as unknown as ProtocolDocument;
}

const emptyFlat = (): Flat => Object.fromEntries(keys.map((key) => [key, emptyOf(key)]));

const NEEDED: [string, ProtocolNeed['section'], number][] = [
  ['review_title', 'question', 1],
  ['protocol_metadata.review_question', 'question', 1],
  ['review_type', 'question', 1],
  ['condition_studied', 'question', 1],
  ['review_rationale', 'question', 1],
  ['review_keywords', 'question', 3],
  ['picots.population.description', 'eligibility', 1],
  ['picots.index_models.description', 'eligibility', 1],
  ['picots.outcomes.description', 'eligibility', 1],
  ['study_design.types', 'eligibility', 1],
  ['protocol_metadata.databases', 'searches', 1],
  ['search_strategy', 'searches', 1],
  ['protocol_metadata.screening_plan', 'methods', 1],
  ['protocol_metadata.data_extraction_plan', 'methods', 1],
  ['protocol_metadata.rob_plan', 'methods', 1],
  ['protocol_metadata.data_synthesis_strategy', 'methods', 1],
  ['protocol_metadata.start_date', 'registration', 1],
  ['protocol_metadata.named_contact', 'registration', 1],
  ['protocol_metadata.named_contact_email', 'registration', 1],
  ['protocol_metadata.organisational_affiliation', 'registration', 1],
  ['protocol_metadata.funding', 'registration', 1],
  ['protocol_metadata.conflicts_of_interest', 'registration', 1],
  ['protocol_metadata.country', 'registration', 1],
];

function itemsOf(value: FieldValue): number {
  if (typeof value === 'string') return value.trim() ? 1 : 0;
  if (Array.isArray(value)) return value.filter((item) => item.trim()).length;
  return 0;
}

/** `_NOT_NEEDED_BY_TYPE`: what a review type does without. */
const NOT_NEEDED: Record<string, string[]> = {
  scoping: ['picots.outcomes.description', 'protocol_metadata.rob_plan'],
};

/** `protocol_needs`: the type is missing while nobody chose it, not by what is stored. */
const needsOf = (values: Flat, typeChosen: boolean = values.review_type != null): ProtocolNeed[] =>
  NEEDED.filter(([key]) => !NOT_NEEDED[String(values.review_type)]?.includes(key)).map(([key, section, minimum]) => ({
    key,
    section,
    minimum,
    missing: key === 'review_type' ? !typeChosen : itemsOf(values[key]) < minimum || firstBlank(values[key]) !== undefined,
  }));

const LABELS = Object.fromEntries(SLOTS.map((slot) => [slot, slot.replaceAll('_', ' ')]));

/** `waiting_slots` and the page's labels, as the read derives them from the saved type. */
export const framesOf = (type: unknown, labels: Record<string, string> = LABELS): Pick<ProtocolRead, 'more_slots' | 'labels'> => ({
  more_slots: type === 'scoping' ? ['comparator_models', 'outcomes', 'timing'] : [],
  labels: {
    ...labels,
    ...(type === 'scoping' ? {index_models: 'Concept', setting_and_intended_use: 'Context'} : {}),
    ...(type === 'diagnostic' ? {condition_studied: 'Target condition'} : {}),
  },
});

/** A complete, valid read: all 23 needs, `can_edit`, `base_version: 3`. */
export function protocolRead(over: Partial<ProtocolRead> = {}): ProtocolRead {
  const values = emptyFlat();
  return {
    document: nest(values),
    version: 3,
    base_version: 3,
    revision: 7,
    can_edit: true,
    is_empty: false,
    // The route's rule: a saved protocol that is not empty has a Word file.
    word: !over.is_empty,
    ai_fields: [],
    labels: LABELS,
    preview: null,
    needs: needsOf(values),
    screening_began_at: null,
    review_type_chosen: false,
    more_slots: [],
    marks: {last: null, final: null, can_withdraw: false},
    ...over,
  };
}

/** What the protocol's search text holds, as `GET /search-strategy/protocol` says it: nothing, unless `over` does. */
export const protocolQueryRead = (over: Partial<ProtocolQueryRead> = {}): ProtocolQueryRead => ({
  origin: 'none',
  protocol_text: '',
  query_text: null,
  document: null,
  strategy_version: null,
  written: null,
  saved_at: null,
  saved_by_name: null,
  protocol_version: 3,
  question_changed: false,
  databases: [],
  ...over,
});

/** The same read with these flat values laid over the empty document; needs follow. */
export function protocolReadWith(values: Flat, over: Partial<ProtocolRead> = {}): ProtocolRead {
  const flat = {...emptyFlat(), ...values};
  return protocolRead({document: nest(flat), needs: needsOf(flat), review_type_chosen: flat.review_type != null, ...over});
}

/** A read of the API before the planned use of AI: its document has no such key. */
export function readBeforeTexts(read: ProtocolRead = protocolRead()): ProtocolRead {
  const metadata: Record<string, unknown> = {...read.document.protocol_metadata};
  delete metadata.planned_ai_use;
  return {...read, document: {...read.document, protocol_metadata: metadata}} as ProtocolRead;
}

/** A read of the API before the queries by database: its document has no such key. */
export function readBeforeQueries(read: ProtocolRead = protocolRead()): ProtocolRead {
  const metadata: Record<string, unknown> = {...read.document.protocol_metadata};
  delete metadata.database_queries;
  return {...read, document: {...read.document, protocol_metadata: metadata}} as ProtocolRead;
}

/** What the previous API answers: its 21 needs, neither of the keys that announce the frames, no marks, no Word file, no planned use of AI and no queries by database. */
export function previousRead(over: Partial<ProtocolRead> = {}): ProtocolRead {
  const read: Partial<ProtocolRead> = readBeforeQueries(readBeforeTexts(protocolRead(over)));
  delete read.review_type_chosen;
  delete read.more_slots;
  delete read.marks;
  delete read.word;
  const labels = {...read.labels};
  delete labels.condition_studied;
  const needs = (read.needs ?? []).filter((need) => need.key !== 'review_type' && need.key !== 'search_strategy');
  return {...read, labels, needs} as ProtocolRead;
}

// ---- The fake server -------------------------------------------------------------------------

const QUERIES = 'protocol_metadata.database_queries';
/** `_QUERIES_MAX_CHARS`: no schema declares it. */
const QUERIES_MAX = 200_000;

/** `_queries`: entries without a text left out, a missing state or base filled. */
const canonicalQueries = (value: unknown): Record<string, Record<string, string>> =>
  Object.fromEntries(
    Object.entries((value ?? {}) as Record<string, Record<string, string>>)
      .filter(([, entry]) => entry.query.trim())
      .map(([name, entry]) => [name, {query: entry.query, state: entry.state ?? 'written', base: entry.base ?? ''}]),
  );

/** `canonical_value`: list items stripped and blanks dropped; a PICOTS slot description stripped (`_texts`); other text as it is. */
const canonical = (key: string, value: FieldValue): FieldValue => {
  if (key === QUERIES) return canonicalQueries(value);
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean);
  if (typeof value === 'string' && /^picots\.[a-z_]+\.description$/.test(key)) return value.trim();
  return value;
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => [k, sorted(v)]));
  }
  return value;
}

/** The leaves a body sets, flat: `submitted_values`. A stage is one leaf, and so are the queries by database. */
function flatten(node: unknown, at = '', into: Flat = {}): Flat {
  const leaf = at === 'protocol_metadata.review_stage' || at === QUERIES || node === null || typeof node !== 'object' || Array.isArray(node);
  if (leaf) {
    if (at) into[at] = canonical(at, node as FieldValue);
    return into;
  }
  for (const [name, child] of Object.entries(node as Record<string, unknown>)) {
    flatten(child, at ? `${at}.${name}` : name, into);
  }
  return into;
}

/** `_merge`, line for line. A `computed` value that equals the base is still an edit. */
function merge(mine: Flat, base: Flat | null, current: Flat, kept: Flat, computed: Flat = {}) {
  const edits: Flat = {};
  const clashes: ProtocolClash[] = [];
  for (const [key, value] of Object.entries(mine)) {
    if (!(key in computed) && base && same(value, base[key])) continue;
    if (same(value, current[key])) continue;
    const untouchedSince = base !== null && same(current[key], base[key]);
    if (untouchedSince || (key in kept && same(kept[key], current[key]))) edits[key] = value;
    else clashes.push({key, current: current[key]});
  }
  return {edits, clashes};
}

/** `MAX_SCANNED_CHARS`: a longer text is never searched, so it is typed whatever it holds. */
const MAX_SCANNED = 200_000;
const core = (query: string) => query.replace(/^[\r\n]+|[\r\n]+$/g, '');

/** `block_of`: where the query stands in the text as whole lines, when it does so exactly once. */
function blockOf(text: string, query: string): [number, number] | null {
  if (!core(query).trim() || text.length > MAX_SCANNED) return null;
  const size = core(query).split('\n').length;
  const lines = text.split('\n');
  const places = lines.flatMap((_, at): [number, number][] => {
    const found = lines.slice(at, at + size).join('\n');
    // A blank line beside the query is no part of its place.
    if (found !== core(found) || !sameQuery(found, query)) return [];
    const start = lines.slice(0, at).join('\n').length + (at > 0 ? 1 : 0);
    return [[start, start + found.length]];
  });
  return places.length === 1 ? places[0] : null;
}

/** `LIMIT_KEYS`, by their name in `ProtocolLimitFields`. */
const LIMITS = ['search_date_from', 'search_date_to', 'language_restrictions'] as const;
type LimitFields = NonNullable<ProtocolQueryRead['written']>;

/** What `POST /protocol/search` takes. */
interface SearchSaveBody {
  base_version: number;
  fields: unknown;
  note: string | null;
  keep: ProtocolClash[];
  strategy_version: number;
  placement: 'replace' | 'append' | null;
}

type SchemaNode = {
  $ref?: string;
  properties?: Record<string, SchemaNode>;
  additionalProperties?: SchemaNode | boolean;
  propertyNames?: SchemaNode;
  maxProperties?: number;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  items?: SchemaNode;
};
const apiSchemas = (
  JSON.parse(readFileSync(path.resolve(process.cwd(), 'frontend/types/api/openapi.json'), 'utf8')) as {
    components: {schemas: Record<string, SchemaNode>};
  }
).components.schemas;
const deref = (node: SchemaNode): SchemaNode => (node.$ref ? deref(apiSchemas[node.$ref.split('/').pop() as string]) : node);

/** As Python's `len`: a character outside the basic plane is one, not two units. */
const lengthOf = (text: string): number => [...text].length;

/** What FastAPI refuses before the service runs: the bounds the schema declares, and U+0000. */
function refused(value: unknown, node: SchemaNode, loc: (string | number)[]): {type: string; loc: (string | number)[]; msg: string}[] {
  const schema = deref(node);
  if (typeof value === 'string') {
    if (value.includes('\u0000')) return [{type: 'value_error', loc, msg: 'Strings must not contain the NUL character (U+0000)'}];
    if (schema.maxLength !== undefined && lengthOf(value) > schema.maxLength) {
      return [{type: 'string_too_long', loc, msg: `String should have at most ${schema.maxLength} characters`}];
    }
    if (schema.minLength !== undefined && lengthOf(value) < schema.minLength) {
      return [{type: 'string_too_short', loc, msg: `String should have at least ${schema.minLength} character`}];
    }
    return [];
  }
  if (Array.isArray(value)) {
    const own =
      schema.maxItems !== undefined && value.length > schema.maxItems
        ? [{type: 'too_long', loc, msg: `List should have at most ${schema.maxItems} items`}]
        : [];
    return [...own, ...value.flatMap((item, index) => (schema.items ? refused(item, schema.items, [...loc, index]) : []))];
  }
  if (value !== null && typeof value === 'object' && schema.properties) {
    return Object.entries(value).flatMap(([name, child]) =>
      schema.properties?.[name] ? refused(child, schema.properties[name], [...loc, name]) : [],
    );
  }
  // A map: the queries by database are the only one.
  const {additionalProperties: entry, propertyNames: names} = schema;
  if (value !== null && typeof value === 'object' && typeof entry === 'object') {
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) {
      return [{type: 'too_long', loc, msg: `Dictionary should have at most ${schema.maxProperties} items`}];
    }
    const own = Object.entries(value).flatMap(([name, child]) => [
      ...(names ? refused(name, names, [...loc, name, '[key]']) : []),
      ...refused(child, entry, [...loc, name]),
    ]);
    const size = Object.values(value as Record<string, {query: string}>).reduce((sum, {query}) => sum + lengthOf(query), 0);
    if (own.length > 0 || size <= QUERIES_MAX) return own;
    return [{type: 'value_error', loc, msg: 'Value error, The queries hold at most 200,000 characters in all'}];
  }
  return [];
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

interface StoredMark {
  number: number;
  kind: 'final' | 'amendment' | 'withdrawn';
  version: number;
  reason: string | null;
  date: string;
  screening_begun: boolean;
  author: string;
  /** The text of the version marked. */
  text: Flat;
}

/** When the fake server's marks are dated. */
export const MARKED_AT = '2026-12-24T12:00:00Z';

/** `_UNCOUNTED`: changes the marks never count. */
const counted = (key: ProtocolFieldKey) =>
  PROTOCOL_FIELDS[key].section !== 'registration' && PROTOCOL_FIELDS[key].control !== 'switch';

/**
 * The stored protocol and its versions, answering the page's routes. `externalWrite` is a colleague
 * (or an agent) saving: it cuts a version. Every request is recorded with its parsed body.
 */
export function createProtocolServer(initial: Flat = {}, projectId = 'p1', options: {chosen?: boolean; aiFields?: string[]} = {}) {
  let live: Flat = {...emptyFlat(), ...initial};
  /** Somebody chose the stored type; `chosen: false` is a default nobody picked. */
  let chosen = options.chosen ?? live.review_type != null;
  let latest = 3;
  /** The fields an AI draft wrote and nobody has changed since. */
  let ai = options.aiFields ?? [];
  /** The stored text was changed outside prumo (SQL): no version holds it yet. */
  let stale = false;
  const snapshots = new Map<number, Flat>([[3, structuredClone(live)]]);
  const requests: RecordedRequest[] = [];
  let hold: Promise<void> | null = null;
  let fail: 'network' | null = null;
  let midSave: (() => void) | null = null;
  const marks: StoredMark[] = [];
  let screeningBegan: string | null = null;
  let loseMark = false;

  /** `standing`: the mark in force and the amendments since its `final`. */
  const standing = () => {
    const last = marks.at(-1) ?? null;
    if (!last || last.kind === 'withdrawn') return {last, final: null, amendment: null};
    const first = [...marks].reverse().find((mark) => mark.kind === 'final') as StoredMark;
    return {last, final: last, amendment: last.kind === 'amendment' ? last.number - first.number : null};
  };
  const changedSince = (text: Flat) => keys.filter((key) => counted(key) && !same(text[key], live[key]));
  const marksRead = (): ProtocolRead['marks'] => {
    const {last, final, amendment} = standing();
    return {
      last: last?.number ?? null,
      final: final && {
        version: final.version,
        date: final.date,
        amendment,
        changed: changedSince(final.text),
        screening_begun: final.screening_begun,
      },
      can_withdraw: final !== null && amendment === null && screeningBegan === null,
    };
  };

  const read = (): ProtocolRead =>
    protocolRead({
      document: nest(live),
      needs: needsOf(live, chosen),
      review_type_chosen: chosen,
      ...framesOf(live.review_type),
      version: latest,
      base_version: latest + (stale ? 1 : 0),
      ai_fields: ai,
      screening_began_at: screeningBegan,
      marks: marksRead(),
    });

  /** `versioned_write`: an outside change is kept as its own version before the write that follows it. */
  const recordOutside = () => {
    if (!stale) return;
    latest += 1;
    snapshots.set(latest, structuredClone(live));
    stale = false;
  };

  const cut = (values: Flat) => {
    recordOutside();
    if ('review_type' in values && !same(values.review_type, live.review_type)) chosen = values.review_type != null;
    ai = ai.filter((key) => !(key in values) || same(values[key], live[key]));
    live = {...live, ...values};
    latest += 1;
    snapshots.set(latest, structuredClone(live));
  };

  const route = `*/api/v1/projects/${projectId}/protocol`;
  /** The read of the protocol's query: change `read` to change what it says; `fail` answers instead of it. */
  const query = {read: protocolQueryRead(), gets: 0, fail: null as null | (() => Response), hold: null as null | Promise<void>};
  /**
   * The save from Search. `strategy` answers the stored strategy; `fail` answers instead of the server;
   * `hold` keeps the answer back, once made. The strategies saved so far start with the one `query.read` names.
   */
  const search = {
    strategy: (): StrategyRead | null => null,
    posts: [] as SearchSaveBody[],
    fail: null as null | (() => Response),
    hold: null as null | Promise<void>,
  };
  let frozen: Pick<ProtocolQueryRead, 'query_text' | 'document' | 'strategy_version' | 'written' | 'saved_at'>[] | null = null;

  /** `save_to_protocol`, by its rule and in its order. */
  const saveSearch = (body: SearchSaveBody): Response => {
    const invalid = (message: string, field: string) =>
      HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message, details: {field}}}, {status: 422});
    const problems = refused(body.fields, apiSchemas.ProtocolFieldsWrite, ['body', 'fields']);
    if (problems.length > 0) {
      return HttpResponse.json(
        {ok: false, error: {code: 'VALIDATION_ERROR', message: problems[0].msg, details: {errors: problems}}},
        {status: 422},
      );
    }
    const sent = flatten(body.fields);
    const searches = (key: string) => PROTOCOL_FIELDS[key as ProtocolFieldKey].section === 'searches';
    if (Object.keys(sent).some((key) => key === 'search_strategy' || !searches(key))) return invalid('Not saved with the search', 'fields');
    if (body.keep.some(({key}) => !searches(key))) return invalid('keep names fields this save cannot write', 'keep');
    const strategy = search.strategy();
    if (strategy?.row_version !== body.strategy_version) {
      return HttpResponse.json({ok: false, error: {code: 'STRATEGY_CHANGED', message: 'STRATEGY_CHANGED'}}, {status: 409});
    }
    const query_ = core(strategy.query_text);
    if (!query_.trim()) return invalid('This strategy has nothing to search yet.', 'strategy_version');
    const blocks = strategy.document.mode === 'blocks';
    if (blocks && LIMITS.some((name) => `protocol_metadata.${name}` in sent)) return invalid("Dates and languages come from the strategy's limits.", 'fields');
    recordOutside();
    frozen ??= query.read.origin === 'saved' && query.read.saved_at !== null ? [query.read] : [];
    const text = String(live.search_strategy);
    const working = {query_text: strategy.query_text, written: strategy.protocol_fields ?? {}};
    const held = [...frozen, working].find((one) => blockOf(text, one.query_text ?? ''));
    const block = held && blockOf(text, held.query_text ?? '');
    const appended = `${text}\n\nPubMed strategy:\n${query_}`;
    let after: string | null = null;
    if (!text.trim()) after = query_;
    else if (block) after = text.slice(0, block[0]) + query_ + text.slice(block[1]);
    else if (body.placement === 'replace') after = query_;
    else if (body.placement === 'append' && blockOf(appended, query_)) after = appended;
    if (after === null) return refusal('STRATEGY_TEXT_TYPED', [{key: 'search_strategy', current: text}]);
    const next: LimitFields = strategy.protocol_fields ?? {};
    const computed: Flat = {search_strategy: after};
    for (const name of LIMITS) {
      const key = `protocol_metadata.${name}`;
      if (key in sent) continue;
      if (next[name] != null) computed[key] = next[name];
      // A blank goes only over what the last save wrote.
      else if (held?.written?.[name] != null && live[key] === held.written[name]) computed[key] = '';
    }
    const kept = Object.fromEntries(body.keep.map((clash) => [clash.key, canonical(clash.key, clash.current)]));
    const base = body.base_version <= latest ? (snapshots.get(body.base_version) ?? null) : null;
    const {edits, clashes} = merge({...sent, ...computed}, base, live, kept, computed);
    if (clashes.length > 0) return refusal('FIELD_CLASH', clashes);
    if (Object.keys(edits).length > 0 || frozen[0]?.strategy_version !== strategy.row_version) {
      const {query_text, document, row_version} = strategy;
      frozen = [{query_text, document, strategy_version: row_version, written: next, saved_at: MARKED_AT}, ...frozen];
    }
    if (Object.keys(edits).length > 0) cut(edits);
    query.read = {...query.read, origin: 'saved', protocol_text: String(live.search_strategy), ...frozen[0], protocol_version: latest};
    return HttpResponse.json({ok: true, data: read()});
  };

  /** `mark_protocol`, by its rule and in its order; the answer is a refusal code, or null when it is done. */
  const mark = (body: {kind: StoredMark['kind']; base_version: number; last_mark: number | null; reason?: string | null}, author = 'u1') => {
    const reason = body.reason?.trim() ? body.reason : null;
    const {last, final, amendment} = standing();
    const base = latest + (stale ? 1 : 0);
    const repeated =
      last !== null &&
      last.number === (body.last_mark ?? 0) + 1 &&
      last.kind === body.kind &&
      last.author === author &&
      last.reason === reason &&
      (body.kind === 'withdrawn' || last.version === body.base_version);
    if (repeated) return null;
    if (body.base_version !== base || body.last_mark !== (last?.number ?? null)) return 'PROTOCOL_CHANGED';
    if (body.kind === 'final') {
      if (final || keys.every((key) => same(live[key], emptyOf(key)))) return 'PROTOCOL_MARK_NOT_POSSIBLE';
    } else if (body.kind === 'amendment') {
      if (!final || changedSince(final.text).length === 0) return 'PROTOCOL_MARK_NOT_POSSIBLE';
    } else {
      if (!final || amendment !== null) return 'PROTOCOL_MARK_NOT_POSSIBLE';
      if (screeningBegan !== null) return 'SCREENING_BEGUN';
    }
    const withdrawal = body.kind === 'withdrawn';
    if (!withdrawal) recordOutside();
    marks.push({
      number: (last?.number ?? 0) + 1,
      kind: body.kind,
      version: withdrawal ? (final as StoredMark).version : latest,
      reason,
      date: MARKED_AT,
      screening_begun: !withdrawal && screeningBegan !== null,
      author,
      text: structuredClone(live),
    });
    return null;
  };

  const refusal = (code: string, clashes: ProtocolClash[]) =>
    HttpResponse.json(
      {ok: false, error: {code, message: code, details: {base_version: latest + (stale ? 1 : 0), clashes}}},
      {status: 409},
    );

  const handlers = [
    // No draft, nothing to say: the page reads it on every visit. A test of the draft overrides it.
    http.get(`${route}/draft`, () => HttpResponse.json({ok: true, data: {engine_problem: null, engine: null, limit_until: null, draft: null, kept: null}})),
    http.get(`*/api/v1/projects/${projectId}/search-strategy/protocol`, async () => {
      query.gets += 1;
      const answer = query.fail?.() ?? HttpResponse.json({ok: true, data: query.read});
      await query.hold;
      return answer;
    }),
    http.get(route, async () => {
      requests.push({method: 'GET', path: 'protocol', body: null});
      const answer = read();
      if (hold) await hold;
      return HttpResponse.json({ok: true, data: answer});
    }),
    http.patch(route, async ({request}) => {
      const body = (await request.json()) as {
        base_version: number;
        fields: unknown;
        note: string | null;
        keep: ProtocolClash[];
      };
      requests.push({method: 'PATCH', path: 'protocol', body});
      if (fail === 'network') return HttpResponse.error();
      midSave?.();
      const problems = refused(body.fields, apiSchemas.ProtocolFieldsWrite, ['body', 'fields']);
      if (problems.length > 0) {
        return HttpResponse.json(
          {ok: false, error: {code: 'VALIDATION_ERROR', message: problems[0].msg, details: {errors: problems}}},
          {status: 422},
        );
      }
      recordOutside();
      const mine = flatten(body.fields);
      const kept = Object.fromEntries(body.keep.map((clash) => [clash.key, canonical(clash.key, clash.current)]));
      // `_base_values`: a version at or below the latest is that snapshot; any other number is unknown.
      const base = body.base_version <= latest ? (snapshots.get(body.base_version) ?? null) : null;
      const {edits, clashes} = merge(mine, base, live, kept);
      if (clashes.length > 0) return refusal('FIELD_CLASH', clashes);
      if (Object.keys(edits).length > 0) cut(edits);
      return HttpResponse.json({ok: true, data: read()});
    }),
    http.post(`${route}/search`, async ({request}) => {
      const body = (await request.json()) as SearchSaveBody;
      search.posts.push(body);
      const answer = search.fail?.() ?? saveSearch(body);
      await search.hold;
      return answer;
    }),
    // R9: record the type the person saw as chosen; nothing when it changed or was chosen meanwhile.
    http.post(`${route}/review-type/confirm`, async ({request}) => {
      const body = (await request.json()) as {review_type: string};
      requests.push({method: 'POST', path: 'review-type/confirm', body});
      if (fail === 'network') return HttpResponse.error();
      midSave?.();
      if (live.review_type === body.review_type && !chosen) {
        recordOutside();
        chosen = true;
        latest += 1;
        snapshots.set(latest, structuredClone(live));
      }
      return HttpResponse.json({ok: true, data: read()});
    }),
    http.post(`${route}/marks`, async ({request}) => {
      const body = (await request.json()) as Parameters<typeof mark>[0];
      requests.push({method: 'POST', path: 'marks', body});
      if (fail === 'network') return HttpResponse.error();
      midSave?.();
      // `last_mark` has no default: a body without it is refused before the service.
      if (!('last_mark' in body)) return HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message: 'last_mark'}}, {status: 422});
      const code = mark(body);
      if (loseMark) {
        loseMark = false;
        return HttpResponse.error();
      }
      return code ? refusal(code, []) : HttpResponse.json({ok: true, data: read()});
    }),
    http.post(`${route}/versions/:number/restore`, async ({request, params}) => {
      const body = (await request.json()) as {base_version: number};
      requests.push({method: 'POST', path: `restore/${String(params.number)}`, body});
      midSave?.();
      const target = snapshots.get(Number(params.number));
      if (!target) return HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404});
      if (body.base_version !== latest + (stale ? 1 : 0)) return refusal('STALE_VERSION', []);
      recordOutside();
      // A restore that changes nothing cuts no version.
      if (!same(target, live)) cut(structuredClone(target));
      return HttpResponse.json({ok: true, data: read()});
    }),
  ];

  return {
    handlers,
    requests,
    query,
    search,
    /** The PATCH bodies, in order. */
    saves: () => requests.filter((entry) => entry.method === 'PATCH').map((entry) => entry.body as Record<string, unknown>),
    read,
    stored: (key: ProtocolFieldKey) => live[key],
    /** A colleague or an agent saving through prumo: cuts a version. */
    externalWrite: (values: Flat) => cut(values),
    /** A change made outside prumo (SQL): no version, and the page's `base_version` becomes `latest + 1`. */
    outsideWrite: (values: Flat) => {
      live = {...live, ...values};
      stale = true;
    },
    versions: () => latest,
    /** One version's text. Not among `handlers`: a test of the versions list brings its own. */
    versionRead: http.get(`${route}/versions/:number`, ({params}) => {
      const number = Number(params.number);
      return HttpResponse.json({ok: true, data: {version: {number}, document: nest(snapshots.get(number) as Flat), changes: []}});
    }),
    /** The marks made, oldest first. */
    marks: () => marks.map(({kind}) => kind),
    /** A colleague's step on the marks, from what is stored now. */
    externalMark: (kind: StoredMark['kind'], reason: string | null = null) => {
      const refused = mark({kind, reason, base_version: latest + (stale ? 1 : 0), last_mark: marks.at(-1)?.number ?? null}, 'colleague');
      if (refused) throw new Error(refused);
    },
    beginScreening: () => {
      screeningBegan = '2026-12-25T08:00:00Z';
    },
    /** The next mark is stored and its answer never arrives. */
    loseNextMarkAnswer: () => {
      loseMark = true;
    },
    /** The next GET answers what is stored now, but only after `release()`. */
    holdGets() {
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = () => {
          hold = null;
          resolve();
        };
      });
      return release;
    },
    /** Runs while the next save, confirm or restore is in flight: after the request arrived, before the server merges. */
    duringSave: (run: (() => void) | null) => {
      midSave = run;
    },
    failSaves: (mode: 'network' | null) => {
      fail = mode;
    },
  };
}
