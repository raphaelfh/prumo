/** Save to protocol, why it is off, and what is said after it. */
import {useId, type Ref} from 'react';

import {Button} from '@/components/ui/button';
import {useProtocolDraft} from '@/hooks/protocol/useProtocolDraft';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import type {SaveSearch} from '@/hooks/protocol/useSaveSearch';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import type {ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {editsIn} from '@/lib/protocol/ledger';
import {blockingEdit, whySaveIsOff, type SaveOff} from '@/lib/protocol/searchSave';

/** `unread` is said by the state line, above. */
const REASONS = {
  reading: 'offReading',
  unsaved: 'offUnsaved',
  conflict: 'offConflict',
  empty: 'offEmpty',
  saving: 'offSaving',
  clash: 'offClash',
  draft: 'offDraft',
  edits: 'offEdits',
  same: 'offSame',
} as const satisfies Record<Exclude<SaveOff, 'unread'>, string>;

interface SaveToProtocolProps {
  doc: ProtocolDocumentApi;
  draft: StrategyDraft;
  query: ReturnType<typeof useProtocolQuery>;
  /** Held by the view: a save must not go with the pane. */
  saving: SaveSearch;
  /** The line that says whether the protocol holds this strategy. */
  stateId: string;
  buttonRef: Ref<HTMLButtonElement>;
  goTo: (key: ProtocolFieldKey) => void;
  onAmend: () => void;
}

export function SaveToProtocol(props: SaveToProtocolProps) {
  if (props.doc.ledger.read.can_edit) return <ManagerSave {...props} />;
  return <p className="text-muted-foreground">{t('protocolSearch', 'notManager')}</p>;
}

function ManagerSave({doc, draft, query, saving, stateId, buttonRef, goTo, onAmend}: SaveToProtocolProps) {
  const reasonId = useId();
  const guardedNavigate = useGuardedNavigate();
  const {projectId, ledger} = doc;
  const {saved, conflict} = draft;
  const drafting = useProtocolDraft(projectId, true).data?.draft?.status === 'running';
  const off = useProtocolFact<SaveOff | ''>(
    doc,
    (edits, {read}) =>
      whySaveIsOff({
        unread: query.isError,
        query: query.data,
        unsaved: draft.unsaved && conflict === null,
        conflict: conflict !== null,
        strategy: saved,
        saving: doc.saving,
        clash: openClashKeys(edits, ledger) !== '',
        drafting,
        read,
        edits,
      }) ?? '',
  );
  const {running, outcome, changedBy} = saving;
  const reason = running ? '' : off;
  const goToEdit = () => {
    const key = blockingEdit(editsIn(doc.form.getValues(), ledger), saved?.document.mode);
    if (key) goTo(key);
  };
  const changedSinceFinal = (ledger.read.marks?.final?.changed.length ?? 0) > 0;

  return (
    <div className="space-y-1">
      <Button
        ref={buttonRef}
        size="sm"
        // Never disabled: it would drop the focus it holds after a save.
        aria-disabled={running || off !== ''}
        aria-describedby={reason === '' ? undefined : reason === 'unread' ? stateId : reasonId}
        onClick={() => {
          if (!running && off === '') saving.save();
        }}
      >
        {t('protocolSearch', running ? 'saving' : 'save')}
      </Button>
      {reason !== '' && reason !== 'unread' && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p id={reasonId} className="text-muted-foreground">
            {t('protocolSearch', REASONS[reason])}
          </p>
          {reason === 'edits' && (
            <Button variant="link" size="xs" className="-ml-2" onClick={goToEdit}>
              {t('protocolSearch', 'goToField')}
            </Button>
          )}
        </div>
      )}
      {/* An answer that was lost can have been a save: then the protocol holds it. */}
      {outcome === 'failed' && off !== 'same' && (
        <p role="alert" className="text-destructive">
          {t('protocolSearch', 'saveFailed')}
        </p>
      )}
      {changedBy !== null && off !== 'same' && (
        <p role="alert" className="text-destructive">
          {fillCopy(t('protocolSearch', 'strategyChanged'), {name: changedBy})}
        </p>
      )}
      {outcome === 'saved' && (
        <>
          <div className="flex flex-wrap items-center gap-x-2">
            <p role="status" className="text-foreground">
              {t('protocolSearch', 'saved')}
            </p>
            <Button variant="link" size="xs" className="-ml-2" onClick={() => guardedNavigate(`/projects/${projectId}?tab=search`)}>
              {t('protocolSearch', 'goToSources')}
            </Button>
          </div>
          {changedSinceFinal && (
            <div className="flex flex-wrap items-center gap-x-2">
              <p className="text-foreground">{t('protocolSearch', 'notAmendment')}</p>
              <Button variant="link" size="xs" className="-ml-2" onClick={onAmend}>
                {t('protocolSearch', 'recordAmendment')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
