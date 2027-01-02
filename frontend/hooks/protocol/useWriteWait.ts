import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useDrafting} from '@/hooks/protocol/useProtocolDraft';
import {openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {ProtocolSearchCopyKey} from '@/lib/copy/protocolSearch';

/** What a button that writes to the form waits for. What the person types waits for nothing. */
export type WriteWait = 'saving' | 'clash' | 'draft';

/** The sentence under such a button; none for a save, which lasts a moment: it would only flash. */
export const WHY_WAIT: Record<WriteWait, ProtocolSearchCopyKey | null> = {
  saving: null,
  clash: 'offClash',
  draft: 'offDraft',
};

export function useWriteWait(doc: ProtocolDocumentApi): WriteWait | null {
  const clashing = useProtocolFact(doc, (edits, ledger) => openClashKeys(edits, ledger) !== '');
  const drafting = useDrafting(doc.projectId);
  return doc.saving ? 'saving' : clashing ? 'clash' : drafting ? 'draft' : null;
}
