import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {contentCount, readValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

/**
 * "More details", and how many of the blocks behind it hold something, what is typed included.
 * `blocks`: the fields of each; none when nothing is behind it now.
 */
export function MoreDetails({doc, blocks}: {doc: ProtocolDocumentApi; blocks: ProtocolFieldKey[][]}) {
  const filled = useProtocolFact(doc, (edits, ledger) => {
    const holds = (key: ProtocolFieldKey) =>
      contentCount(key in edits ? (edits[key] as FieldValue) : readValue(ledger.read.document, key)) > 0;
    return blocks.filter((keys) => keys.some(holds)).length;
  });
  return filled === 0 ? t('protocol', 'moreDetails') : fillCopy(t('protocol', 'moreDetailsFilled'), {n: filled});
}
