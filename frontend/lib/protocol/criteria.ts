/**
 * The criteria lists by element, and what moving a criterion between elements does to two of them.
 * Pure. A move never changes Include into Exclude: it takes a destination column, never a side.
 */
import {
  contentCount,
  listItems,
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  sideOf,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type SlotKey,
} from '@/lib/protocol/fields';

export type ColumnId = SlotKey | 'general';

export interface CriteriaColumn {
  id: ColumnId;
  slot?: SlotKey;
  description?: ProtocolFieldKey;
  inclusion: ProtocolFieldKey;
  exclusion: ProtocolFieldKey;
}

const columnIdOf = (key: ProtocolFieldKey): ColumnId => PROTOCOL_FIELDS[key].slot ?? 'general';

/** In page order: the six PICOTS elements, then the general criteria. Derived from PROTOCOL_FIELDS; the only grouping there is. */
export const CRITERIA_COLUMNS: readonly CriteriaColumn[] = (() => {
  const columns = new Map<ColumnId, Partial<CriteriaColumn>>();
  for (const key of PROTOCOL_KEYS) {
    const {control, slot} = PROTOCOL_FIELDS[key];
    if (control !== 'criteria' && !(slot && control === 'prose')) continue;
    const id = columnIdOf(key);
    const column = columns.get(id) ?? {id, ...(slot ? {slot} : {})};
    const part = control === 'prose' ? 'description' : sideOf(key) === 'include' ? 'inclusion' : 'exclusion';
    columns.set(id, {...column, [part]: key});
  }
  return [...columns.values()] as CriteriaColumn[];
})();

/** The fields of one column: its description, when it has one, and its two lists. */
export const columnKeys = ({description, inclusion, exclusion}: CriteriaColumn): ProtocolFieldKey[] => [
  ...(description ? [description] : []),
  inclusion,
  exclusion,
];

/** The column a description, Include or Exclude field belongs to. */
export function columnOf(key: ProtocolFieldKey): CriteriaColumn | undefined {
  // General has no description: without the first test, no key would match it.
  return CRITERIA_COLUMNS.find((column) => Boolean(key) && [column.description, column.inclusion, column.exclusion].includes(key));
}

/** `list` with `text` in the place `stored` gives it: after its nearest stored neighbour before it, else before the nearest after it, else last. */
export function placeBack(list: string[], text: string, stored: string[]): string[] {
  const order = listItems(stored);
  const at = order.indexOf(text.trim());
  const find = (item: string) => list.findIndex((entry) => entry.trim() === item);
  const before = order.slice(0, Math.max(at, 0)).reverse().map(find).find((index) => index >= 0);
  const after = order.slice(at + 1).map(find).find((index) => index >= 0);
  const index = at < 0 ? list.length : before !== undefined ? before + 1 : (after ?? list.length);
  return [...list.slice(0, index), text, ...list.slice(index)];
}

export interface CriterionMove {
  text: string;
  from: ProtocolFieldKey;
  to: ProtocolFieldKey;
  source: string[];
  target: string[];
  /** Where the criterion is in `target`. */
  index: number;
}

/** `already`: that list holds the same text, so nothing moves: merging the two copies cannot be made safe. */
export type MoveResult = CriterionMove | {already: ProtocolFieldKey; text: string};

/**
 * Null for the same column, a blank row or an index that is gone. The side is that of `from`.
 * `at`: the place to take there, for a move being undone; without it, the place the stored list gives.
 */
export function moveCriterion(
  values: ProtocolDocument,
  stored: ProtocolDocument,
  from: ProtocolFieldKey,
  index: number,
  to: ColumnId,
  at?: number,
): MoveResult | null {
  const home = columnOf(from);
  const away = CRITERIA_COLUMNS.find((column) => column.id === to);
  const list = readValue(values, from) as string[];
  const item = list[index];
  const text = item?.trim();
  if (!home || !away || home === away || !text) return null;
  const toKey = from === home.inclusion ? away.inclusion : away.exclusion;
  const there = readValue(values, toKey) as string[];
  if (listItems(there).includes(text)) return {already: toKey, text};
  const target =
    at === undefined ? placeBack(there, item, readValue(stored, toKey) as string[]) : [...there.slice(0, at), item, ...there.slice(at)];
  return {
    text,
    from,
    to: toKey,
    source: list.filter((_, at) => at !== index),
    target,
    index: target.findIndex((entry) => entry.trim() === text),
  };
}

/** The columns of `slots` that hold nothing in this document: no description, no include, no exclude. */
export function emptyColumns(document: ProtocolDocument, slots: readonly SlotKey[]): ColumnId[] {
  return CRITERIA_COLUMNS.filter(
    (column) =>
      column.slot &&
      slots.includes(column.slot) &&
      columnKeys(column).every((key) => contentCount(readValue(document, key)) === 0),
  ).map((column) => column.id);
}
