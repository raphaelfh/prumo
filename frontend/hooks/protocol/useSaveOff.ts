import {useProtocolDraft} from '@/hooks/protocol/useProtocolDraft';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {whySaveIsOff, type SaveOff} from '@/lib/protocol/searchSave';

/** Why the strategy cannot be saved to the protocol now; '' when it can. */
export function useSaveOff(
  doc: ProtocolDocumentApi,
  draft: StrategyDraft,
  {data, isError, isPlaceholderData}: ReturnType<typeof useProtocolQuery>,
): SaveOff | '' {
  const {projectId, ledger, saving} = doc;
  const {saved, conflict, unsaved} = draft;
  const asks = ledger.read.can_edit && draft.document !== null;
  const drafting = useProtocolDraft(projectId, asks).data?.draft?.status === 'running';
  const query = isPlaceholderData ? undefined : data;
  const inConflict = conflict !== null;
  // A conflict is said by itself.
  const waiting = unsaved && !inConflict;
  return useProtocolFact<SaveOff | ''>(
    doc,
    (edits, {read}) =>
      whySaveIsOff({
        unread: isError,
        query,
        unsaved: waiting,
        conflict: inConflict,
        strategy: saved,
        saving,
        clash: openClashKeys(edits, ledger) !== '',
        drafting,
        read,
        edits,
      }) ?? '',
  );
}
