/** Save to protocol, why it is off, and what is said after it. */
import {useId, type Ref} from 'react';

import {LINE_LINK} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {SaveSearch} from '@/hooks/protocol/useSaveSearch';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import type {ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {editsIn} from '@/lib/protocol/ledger';
import {blockingEdit, type SaveOff} from '@/lib/protocol/searchSave';
import {FOCUS_SOURCES, sourcesLink} from '@/lib/protocol/view';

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
  /** Why it cannot be saved now (`useSaveOff`). */
  off: SaveOff | '';
  /** Held by the view: a save must not go with the pane. */
  saving: SaveSearch;
  /** The line that says whether the protocol holds this strategy. */
  stateId: string;
  buttonRef: Ref<HTMLButtonElement>;
  goTo: (key: ProtocolFieldKey) => void;
  /** `opener` gets the focus back. */
  onAmend: (opener: HTMLElement) => void;
}

export function SaveToProtocol(props: SaveToProtocolProps) {
  if (props.doc.ledger.read.can_edit) return <ManagerSave {...props} />;
  return <p className="text-muted-foreground">{t('protocolSearch', 'notManager')}</p>;
}

function ManagerSave({doc, draft, off, saving, stateId, buttonRef, goTo, onAmend}: SaveToProtocolProps) {
  const reasonId = useId();
  const guardedNavigate = useGuardedNavigate();
  const {projectId, ledger} = doc;
  // As for the header, whose dialog it opens: not over a save or a waiting choice.
  const amendOff = useProtocolFact(doc, openClashKeys) !== '' || doc.saving;
  const {running, outcome, changed} = saving;
  const reason = running ? '' : off;
  const goToEdit = () => {
    const key = blockingEdit(editsIn(doc.form.getValues(), ledger), draft.saved?.document.mode);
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
            <Button variant="link" size="xs" className={LINE_LINK} onClick={goToEdit}>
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
      {/* Edits that wait for their own save are the reason above: it names the next step. */}
      {changed !== null && off !== 'same' && !(changed === 'edits' && off === 'edits') && (
        <p role="alert" className="text-destructive">
          {changed === 'edits'
            ? t('protocolSearch', 'youEdited')
            : changed.by === null
              ? t('protocolSearch', 'youChanged')
              : fillCopy(t('protocolSearch', 'strategyChanged'), {name: changed.by})}
        </p>
      )}
      {outcome === 'saved' && (
        <>
          <div className="flex flex-wrap items-center gap-x-2">
            <p role="status" className="text-foreground">
              {t('protocolSearch', 'saved')}
            </p>
            <Button
              variant="link"
              size="xs"
              className={LINE_LINK}
              onClick={() => guardedNavigate(sourcesLink(projectId), {state: FOCUS_SOURCES})}
            >
              {t('protocolSearch', 'goToSources')}
            </Button>
          </div>
          {changedSinceFinal && (
            <div className="flex flex-wrap items-center gap-x-2">
              <p className="text-foreground">{t('protocolSearch', 'notAmendment')}</p>
              <Button
                variant="link"
                size="xs"
                className={LINE_LINK}
                aria-disabled={amendOff}
                onClick={(event) => {
                  if (!amendOff) onAmend(event.currentTarget);
                }}
              >
                {t('protocolSearch', 'recordAmendment')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
