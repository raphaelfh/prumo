/**
 * The texts a methods field can start from, by review type, and what inserting one does. Pure:
 * an insertion is computed from the form's values and written by the caller. It only adds.
 */
import {t} from '@/lib/copy';
import type {ProtocolTextsCopyKey} from '@/lib/copy/protocolTexts';
import {firstBlank} from '@/lib/protocol/blanks';
import {readValue, type Edits, type ProtocolDocument, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {isUnconfirmed} from '@/lib/protocol/frames';
import {PROTOCOL_RULES} from '@/lib/protocol/rules';
import {databaseId} from '@/lib/search/databaseId';
import type {ReviewType} from '@/types/project';

const FIELDS = [
  'protocol_metadata.screening_plan',
  'protocol_metadata.data_extraction_plan',
  'protocol_metadata.rob_plan',
  'protocol_metadata.data_synthesis_strategy',
  'protocol_metadata.databases',
] as const satisfies readonly ProtocolFieldKey[];

export type StartingField = (typeof FIELDS)[number];

export interface StartingText {
  label: ProtocolTextsCopyKey;
  /** The sentences: for a text field, or for Other sources when `items` is there. */
  text: ProtocolTextsCopyKey;
  /** Databases to add, by the shortcut of two. */
  items?: readonly string[];
  /** A short line under the option's name in the menu. */
  note?: ProtocolTextsCopyKey;
}

/** `by`: the whole menu for that type; `any`: the menu for no type, Other and an unknown value. */
interface Menu {
  any: StartingText[];
  by: Partial<Record<ReviewType, StartingText[]>>;
}

const PUBMED = 'MEDLINE (via PubMed)';
const EMBASE = 'Embase';
const CORE = [PUBMED, EMBASE, 'Scopus'];
const ACCURACY = [PUBMED, EMBASE, 'Web of Science Core Collection'];

interface UsualDatabases {
  items: readonly string[];
  /** A short line under them. */
  note?: ProtocolTextsCopyKey;
}

const USUAL: Partial<Record<ReviewType, UsualDatabases>> = {
  // Trial registers are no bibliographic database and are never added to this list.
  interventional: {items: [PUBMED, EMBASE, 'Cochrane Central Register of Controlled Trials (CENTRAL)'], note: 'registers'},
  predictive_model: {items: [...CORE, 'IEEE Xplore']},
  diagnostic: {items: ACCURACY},
  prognostic: {items: ACCURACY},
  qualitative: {items: [PUBMED, EMBASE, 'CINAHL', 'APA PsycInfo']},
  scoping: {items: [PUBMED, EMBASE, 'CINAHL', 'Scopus']},
};

const shortcut = (items: readonly string[]): StartingText[] => [{label: 'dbShort', text: 'dbShortText', items, note: 'alsoOther'}];
const TWO = shortcut([PUBMED, EMBASE]);

const describe: StartingText = {label: 'synDescribe', text: 'synDescribeText'};
const pool = (text: ProtocolTextsCopyKey): StartingText[] => [{label: 'synPool', text}, describe];

const MENUS: Record<StartingField, Menu> = {
  'protocol_metadata.screening_plan': {
    any: [
      {label: 'selectTwo', text: 'selectTwoText'},
      {label: 'selectShort', text: 'selectShortText'},
    ],
    by: {},
  },
  'protocol_metadata.data_extraction_plan': {
    any: [
      {label: 'extractTwo', text: 'extractTwoText'},
      {label: 'extractShort', text: 'extractShortText'},
    ],
    by: {},
  },
  'protocol_metadata.rob_plan': {
    any: [],
    by: {
      interventional: [
        {label: 'robRob2', text: 'robRob2Text'},
        {label: 'robRobins', text: 'robRobinsText'},
      ],
      predictive_model: [{label: 'robProbast', text: 'robProbastText'}],
      prognostic: [{label: 'robQuips', text: 'robQuipsText'}],
      diagnostic: [
        {label: 'robQuadas3', text: 'robQuadas3Text'},
        {label: 'robQuadas', text: 'robQuadasText'},
      ],
      qualitative: [{label: 'robJbi', text: 'robJbiText'}],
      scoping: [{label: 'robNone', text: 'robNoneText'}],
    },
  },
  'protocol_metadata.data_synthesis_strategy': {
    any: [describe],
    by: {
      interventional: pool('synPoolInterventionalText'),
      predictive_model: pool('synPoolPredictiveText'),
      diagnostic: pool('synPoolDiagnosticText'),
      prognostic: pool('synPoolPrognosticText'),
      scoping: [{label: 'synMap', text: 'synMapText'}],
      qualitative: [{label: 'synThematic', text: 'synThematicText'}],
    },
  },
  'protocol_metadata.databases': {
    any: TWO,
    by: {
      interventional: TWO,
      predictive_model: TWO,
      diagnostic: TWO,
      prognostic: TWO,
      qualitative: shortcut([PUBMED, 'CINAHL']),
      scoping: TWO,
    },
  },
};

export function isStartingField(key: ProtocolFieldKey): key is StartingField {
  return (FIELDS as readonly ProtocolFieldKey[]).includes(key);
}

/** The type the person sees as chosen: the typed one, else the stored one if somebody chose it; '' for none. */
export function shownType(edits: Edits, read: ProtocolRead): string {
  if ('review_type' in edits) return (edits.review_type as string | null) ?? '';
  return isUnconfirmed(read) ? '' : (read.document.review_type ?? '');
}

/** `more`: choosing a type would add options, or change the usual databases. */
export function startingTexts(field: StartingField, type: string): {options: readonly StartingText[]; more: boolean} {
  const {any, by} = MENUS[field];
  const own = Object.hasOwn(by, type) ? by[type as ReviewType] : undefined;
  return {options: own ?? any, more: !own && Object.keys(by).length > 0};
}

/** The databases most reviews of a type search; the core ones without a type, for Other and for an unknown value. */
export function usualDatabases(type: string): UsualDatabases {
  return (Object.hasOwn(USUAL, type) ? USUAL[type as ReviewType] : undefined) ?? {items: CORE};
}

/** Those of `items` that are not in the list under any spelling. */
function missingFrom(there: string[], items: readonly string[]): string[] {
  const have = new Set(there.map(databaseId));
  return items.filter((item) => !have.has(databaseId(item)));
}

export const missingUsual = (type: string, databases: string[]): string[] =>
  missingFrom(databases, usualDatabases(type).items);

export type Insertion =
  | {
      kind: 'insert';
      edits: Edits;
      /** Databases that were missing; empty for a text field. */
      added: string[];
      /** The field that got a text, and its first blank, else the end of the text. None when only items were added. */
      select?: {key: ProtocolFieldKey; range: [start: number, end: number]};
    }
  | {kind: 'present'}
  | {kind: 'refused'; reason: string}; // the message of PROTOCOL_RULES

const OTHER_SOURCES: ProtocolFieldKey = 'protocol_metadata.other_id_methods';

/** An empty or blank field takes the text alone; otherwise what is there, unchanged, then one empty line. */
function after(before: string, text: string): string {
  if (!before.trim()) return text;
  const breaks = (/\s*$/.exec(before)?.[0].split('\n').length ?? 1) - 1;
  return `${before}${'\n'.repeat(Math.max(0, 2 - breaks))}${text}`;
}

/** The first blank of the text just put at the end of `value`, else the end; counted as a textarea counts. */
function blankIn(value: string, text: string): [number, number] {
  const shown = value.replace(/\r\n?/g, '\n');
  const blank = firstBlank(text);
  if (!blank) return [shown.length, shown.length];
  const start = shown.length - text.length;
  return [start + blank[0], start + blank[1]];
}

export function insertion(field: StartingField, option: StartingText, values: ProtocolDocument): Insertion {
  const edits: Edits = {};
  let added: string[] = [];
  let select: {key: ProtocolFieldKey; range: [number, number]} | undefined;
  if (option.items) {
    const there = readValue(values, field) as string[];
    added = missingFrom(there, option.items);
    if (added.length > 0) edits[field] = [...there, ...added];
  }
  const key: ProtocolFieldKey = option.items ? OTHER_SOURCES : field;
  const text = t('protocolTexts', option.text);
  const before = readValue(values, key) as string;
  if (!before.includes(text)) {
    const value = after(before, text);
    edits[key] = value;
    select = {key, range: blankIn(value, text)};
  }
  const written = Object.keys(edits) as ProtocolFieldKey[];
  if (written.length === 0) return {kind: 'present'};
  // One value over its limit refuses the whole insertion.
  for (const edited of written) {
    const checked = PROTOCOL_RULES[edited].safeParse(edits[edited]);
    if (!checked.success) return {kind: 'refused', reason: checked.error.issues[0].message};
  }
  return {kind: 'insert', edits, added, ...(select ? {select} : {})};
}
