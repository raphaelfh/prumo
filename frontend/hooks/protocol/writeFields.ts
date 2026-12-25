import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {readValue, sameValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';

/**
 * Writes several fields to the form as one change: the only way to write more than one.
 *
 * The page takes a waiting newer read the moment nothing is edited. A field going back to its stored
 * value, written first, can leave that moment between two writes, and the next one would land on the
 * newer read unseen. So the fields that end up different from what is stored are written first, and
 * those that return to it after; among equals the given order stands.
 */
export function writeFields(doc: ProtocolDocumentApi, writes: readonly (readonly [ProtocolFieldKey, FieldValue])[]): void {
  // Read once: a write can bring in a newer read.
  const stored = doc.ledger.read.document;
  const returns = ([key, value]: readonly [ProtocolFieldKey, FieldValue]) =>
    Number(sameValue(value, readValue(stored, key), key));
  for (const [key, value] of [...writes].sort((a, b) => returns(a) - returns(b))) {
    doc.form.setValue(key, value as never, {shouldDirty: true, shouldTouch: true, shouldValidate: true});
  }
}
