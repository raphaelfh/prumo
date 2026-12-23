import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {moveCriterion, type ColumnId, type MoveResult} from '@/lib/protocol/criteria';
import {readValue, sameValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';

/**
 * Writes a move to the form: the destination first, so the criterion is never in neither list.
 *
 * The one exception: the page takes a waiting newer read the moment nothing is edited. When writing
 * the destination first would leave both lists as stored for that moment, the second write would land
 * on the newer read unseen, so the source is written first.
 */
export function applyMove(
  doc: ProtocolDocumentApi,
  from: ProtocolFieldKey,
  index: number,
  to: ColumnId,
  at?: number,
): MoveResult | null {
  const values = doc.form.getValues();
  const stored = doc.ledger.read.document;
  const result = moveCriterion(values, stored, from, index, to, at);
  if (!result || 'already' in result) return result;
  const writes: [ProtocolFieldKey, string[]][] = [
    [result.to, result.target],
    [result.from, result.source],
  ];
  const asStored = (key: ProtocolFieldKey, list: FieldValue) => sameValue(list, readValue(stored, key), key);
  if (asStored(result.to, result.target) && asStored(from, readValue(values, from))) writes.reverse();
  for (const [key, list] of writes) doc.form.setValue(key, list as never, {shouldValidate: true, shouldTouch: true});
  return result;
}
