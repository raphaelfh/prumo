/**
 * What a save would change: the fields whose stored value differs between two documents, compared as
 * the server stores them, in page order. Pure.
 */
import {
  applyEdits,
  listItems,
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  sameValue,
  type Edits,
  type FieldValue,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';

export interface FieldChange {
  key: ProtocolFieldKey;
  before: FieldValue;
  after: FieldValue;
}

/** A value as it will be stored: list items stripped and blank ones dropped, a slot description stripped. */
function stored(key: ProtocolFieldKey, value: FieldValue): FieldValue {
  if (Array.isArray(value)) return listItems(value);
  const spec = PROTOCOL_FIELDS[key];
  if (spec.slot && spec.control === 'prose' && typeof value === 'string') return value.trim();
  return value;
}

/** The changed fields in page order, each with what is stored now and what would be stored. */
export function diffDocuments(before: ProtocolDocument, after: ProtocolDocument): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const key of PROTOCOL_KEYS) {
    const was = readValue(before, key);
    const will = readValue(after, key);
    if (!sameValue(was, will, key)) changes.push({key, before: stored(key, was), after: stored(key, will)});
  }
  return changes;
}

/** The edited fields, in page order: what a save carries, also a field chosen over a stored text. */
export function changesOf(edits: Edits, document: ProtocolDocument): FieldChange[] {
  return PROTOCOL_KEYS.filter((key) => key in edits).map((key) => ({
    key,
    before: stored(key, readValue(document, key)),
    after: stored(key, edits[key] as FieldValue),
  }));
}

const EXCLUSIONS = PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].control === 'criteria' && key.endsWith('.exclusion'));

const exclusionsIn = (document: ProtocolDocument): Set<string> =>
  new Set(EXCLUSIONS.flatMap((key) => stored(key, readValue(document, key)) as string[]));

/**
 * An exclusion reason that is in `before` and in no exclusion list of `after`: removed or reworded.
 * One added, or moved to another element, is not.
 */
export function removesExclusion(before: ProtocolDocument, after: ProtocolDocument): boolean {
  const kept = exclusionsIn(after);
  return [...exclusionsIn(before)].some((reason) => !kept.has(reason));
}

/** The same of a save of `edits`, once screening has begun: answers may cite the reason, so the person is told first. */
export function removesExclusionInUse({document, screening_began_at}: ProtocolRead, edits: Edits): boolean {
  return screening_began_at !== null && removesExclusion(document, applyEdits(document, edits));
}
