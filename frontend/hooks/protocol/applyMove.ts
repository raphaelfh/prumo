import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {writeFields} from '@/hooks/protocol/writeFields';
import {moveCriterion, type ColumnId, type MoveResult} from '@/lib/protocol/criteria';
import type {ProtocolFieldKey} from '@/lib/protocol/fields';

/** Writes a move to the form: the destination first, so the criterion is never in neither list (see `writeFields`). */
export function applyMove(
  doc: ProtocolDocumentApi,
  from: ProtocolFieldKey,
  index: number,
  to: ColumnId,
  at?: number,
): MoveResult | null {
  const result = moveCriterion(doc.form.getValues(), doc.ledger.read.document, from, index, to, at);
  if (!result || 'already' in result) return result;
  writeFields(doc, [
    [result.to, result.target],
    [result.from, result.source],
  ]);
  return result;
}
