/** The search strategy as a view of the protocol page. Once seen it stays mounted, hidden, so a switch loses no typed text. */
import {useEffect, useId, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router';

import {isBehindMore, PlanPanel} from '@/components/protocol/search/PlanPanel';
import {PlanLine} from '@/components/protocol/search/PlanLine';
import {ProtocolState} from '@/components/protocol/search/ProtocolState';
import {ReplaceDialog} from '@/components/protocol/search/ReplaceDialog';
import {SaveToProtocol} from '@/components/protocol/search/SaveToProtocol';
import {limitProblems, NOTHING_HELD, type HeldLimits} from '@/components/protocol/search/StrategyLimits';
import {StrategyView} from '@/components/search/strategy/StrategyView';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import {useSaveSearch} from '@/hooks/protocol/useSaveSearch';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {focusableUntilBlur, returnFocus} from '@/lib/dialogOpener';
import {isFieldKey, PROTOCOL_FIELDS, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';

const QUESTION: ProtocolFieldKey = 'protocol_metadata.review_question';

/** The field of the search part that a history entry asks for (`useGoToField`). */
function askedIn(state: unknown): ProtocolFieldKey | null {
  const key = (state as {goToField?: unknown} | null)?.goToField;
  return typeof key === 'string' && isFieldKey(key) && PROTOCOL_FIELDS[key].section === 'searches' ? key : null;
}

interface ProtocolSearchViewProps {
  doc: ProtocolDocumentApi;
  draft: StrategyDraft;
  visible: boolean;
  onUnfinished: OnUnfinished;
  /** Opens the dialog of the header that records an amendment. */
  onAmend: () => void;
}

export function ProtocolSearchView({doc, draft, visible, onUnfinished, onAmend}: ProtocolSearchViewProps) {
  const goTo = useGoToField(doc);
  const location = useLocation();
  const navigate = useNavigate();
  const container = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const canEdit = doc.ledger.read.can_edit;
  // As it is typed now, saved or not.
  const fromQuestion = useProtocolFact(
    doc,
    (edits, {read}) => String(edits[QUESTION] ?? readValue(read.document, QUESTION)).trim() !== '',
  );

  const concepts = draft.document?.mode === 'blocks' ? draft.document : null;
  const loading = !draft.page && !draft.loadError;
  // Held here, not by the panel: hidden with the view, it comes back as it was.
  const [panelOpen, setPanelOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [held, setHeld] = useState(NOTHING_HELD);
  const hold = (change: Partial<HeldLimits>) => setHeld((now) => ({...now, ...change}));
  const problems = limitProblems(held);
  useUnfinished(concepts !== null && (problems.dates !== null || problems.languages !== null), onUnfinished);
  // Another strategy took the place of the one the limits were written for.
  const [heldFor, setHeldFor] = useState(draft.revision);
  if (heldFor !== draft.revision) {
    setHeldFor(draft.revision);
    setHeld(NOTHING_HELD);
  }

  // A field asked for in another view. Taken once: the entry is replaced, so that a reload does not open it again.
  const asked = visible ? askedIn(location.state) : null;
  const [taken, setTaken] = useState<ProtocolFieldKey | null>(null);
  const [toFocus, setToFocus] = useState<ProtocolFieldKey | null>(null);
  if (asked !== taken) {
    setTaken(asked);
    if (asked && asked !== 'search_strategy') {
      setToFocus(asked);
      setPanelOpen(true);
      if (isBehindMore(asked)) setMore(true);
    }
  }
  const region = () => focusableUntilBlur(container.current);
  useEffect(() => {
    if (asked === null) return;
    void navigate(location, {replace: true, state: null});
    if (asked === 'search_strategy') region()?.focus();
    // Only a new request: the rest are new values every render.
  }, [asked]);

  const closePanel = () => {
    setPanelOpen(false);
    setMore(false);
    setToFocus(null);
    // Of a limit only what is not whole is held.
    setHeld(NOTHING_HELD);
  };
  const query = useProtocolQuery(doc, draft.saved?.row_version ?? null, draft.page !== undefined);
  // Here, not in the pane: the pane goes with *Start over*.
  const saving = useSaveSearch(doc, draft, query.data, visible);
  const stateId = useId();
  const mayEdit = canEdit || (concepts !== null && draft.page?.can_review === true);

  return (
    // It scrolls by itself, and the results pane measures its own height from it.
    <div ref={container} hidden={!visible} className="min-h-0 flex-1 overflow-y-auto outline-hidden [container-type:size]">
      <PlanLine
        doc={doc}
        concepts={concepts}
        loading={loading}
        onEdit={mayEdit ? () => setPanelOpen(true) : undefined}
        editRef={editButton}
      />
      <StrategyView
        projectId={doc.projectId}
        draft={draft}
        visible={visible}
        fromQuestion={fromQuestion}
        onWrite={canEdit ? () => goTo('search_strategy') : undefined}
        onUnfinished={onUnfinished}
        protocolSlot={
          <>
            <ProtocolState id={stateId} draft={draft} query={query} visible={visible} region={region} />
            {draft.document && (
              <SaveToProtocol
                doc={doc}
                draft={draft}
                query={query}
                saving={saving}
                stateId={stateId}
                buttonRef={saveButton}
                goTo={goTo}
                onAmend={onAmend}
              />
            )}
          </>
        }
        primaryInSlot={canEdit}
      />
      <ReplaceDialog
        doc={doc}
        question={saving.question}
        strategy={saving.askedFor}
        visible={visible}
        onAnswer={saving.answer}
        onClose={saving.dismiss}
        onCloseAutoFocus={(event) => returnFocus(event, saveButton.current)}
      />
      <PlanPanel
        // A dialog is not hidden with the view: it waits.
        open={visible && panelOpen && mayEdit}
        doc={doc}
        draft={draft}
        concepts={concepts}
        loading={loading}
        held={held}
        onHold={hold}
        more={more}
        onMore={setMore}
        asked={toFocus}
        onArrived={() => setToFocus(null)}
        onClose={closePanel}
        onCloseAutoFocus={(event) => returnFocus(event, editButton.current)}
      />
    </div>
  );
}
