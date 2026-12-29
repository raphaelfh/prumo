/** The search strategy as a view of the protocol page. Once seen it stays mounted, hidden, so a switch loses no typed text. */
import {useEffect, useId, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router';

import {isBehindMore, PlanPanel} from '@/components/protocol/search/PlanPanel';
import {PlanLine} from '@/components/protocol/search/PlanLine';
import {ProtocolState} from '@/components/protocol/search/ProtocolState';
import {ReplaceDialog} from '@/components/protocol/search/ReplaceDialog';
import {SaveToProtocol} from '@/components/protocol/search/SaveToProtocol';
import {heldOver, limitProblems, NO_PROBLEM, NOTHING_HELD, type HeldLimits} from '@/components/protocol/search/StrategyLimits';
import type {QuestionState} from '@/components/search/strategy/StrategyStart';
import {StrategyView} from '@/components/search/strategy/StrategyView';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import {useKeepWritingInSight} from '@/hooks/protocol/useKeepWritingInSight';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import {useSaveOff} from '@/hooks/protocol/useSaveOff';
import {useSaveSearch} from '@/hooks/protocol/useSaveSearch';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {focusableUntilBlur, returnFocus} from '@/lib/dialogOpener';
import {isFieldKey, PROTOCOL_FIELDS, readValue, type Edits, type ProtocolFieldKey} from '@/lib/protocol/fields';
import type {Ledger} from '@/lib/protocol/ledger';
import {cn} from '@/lib/utils';

const QUESTION: ProtocolFieldKey = 'protocol_metadata.review_question';
const FIRST_PART: ProtocolFieldKey = 'picots.population.description';

/** The field that a history entry asks for (`useGoToField`). */
function fieldAskedIn(state: unknown): ProtocolFieldKey | null {
  const key = (state as {goToField?: unknown} | null)?.goToField;
  return typeof key === 'string' && isFieldKey(key) ? key : null;
}

/** The same, of the search part. */
function askedIn(state: unknown): ProtocolFieldKey | null {
  const key = fieldAskedIn(state);
  return key && PROTOCOL_FIELDS[key].section === 'searches' ? key : null;
}

/** Typed and not saved comes first: the parts of a question are read from the saved protocol. */
function questionState(edits: Edits, {read}: Ledger): QuestionState {
  const isTyped = Object.entries(edits).some(
    ([key, value]) => (key === QUESTION || key.startsWith('picots.')) && typeof value !== 'boolean' && String(value ?? '').trim() !== '',
  );
  if (isTyped) return 'unsaved';
  return String(readValue(read.document, QUESTION) ?? '').trim() === '' ? 'none' : 'saved';
}

interface ProtocolSearchViewProps {
  doc: ProtocolDocumentApi;
  draft: StrategyDraft;
  visible: boolean;
  onUnfinished: OnUnfinished;
  /** Opens the dialog of the header that records an amendment. */
  onAmend: (opener: HTMLElement) => void;
}

export function ProtocolSearchView({doc, draft, visible, onUnfinished, onAmend}: ProtocolSearchViewProps) {
  const goTo = useGoToField(doc);
  const location = useLocation();
  const navigate = useNavigate();
  const container = useRef<HTMLDivElement>(null);
  useKeepWritingInSight(container);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const canEdit = doc.ledger.read.can_edit;
  const question = useProtocolFact(doc, questionState);
  const textUnsaved = useProtocolFact(doc, (edits) => 'search_strategy' in edits);

  const concepts = draft.document?.mode === 'blocks' ? draft.document : null;
  const loading = !draft.page && !draft.loadError;
  const starting = draft.page !== undefined && draft.document === null;
  // Held here, not by the panel: hidden with the view, it comes back as it was.
  const [panelOpen, setPanelOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [held, setHeld] = useState(NOTHING_HELD);
  const hold = (change: Partial<HeldLimits>) => setHeld((now) => ({...now, ...change}));
  const problems = limitProblems(held);
  const [closing, setClosing] = useState(false);
  // What the panel dropped as it was closed: the line above the strategy says so.
  const [notKept, setNotKept] = useState(NO_PROBLEM);
  useUnfinished(concepts !== null && (problems.dates !== null || problems.languages !== null), onUnfinished);
  // Another strategy took the place of the one the limits were written for. The other version of a conflict
  // drops nothing that was never sent.
  const [heldFor, setHeldFor] = useState({revision: draft.revision, restarts: draft.restarts});
  if (heldFor.revision !== draft.revision || heldFor.restarts !== draft.restarts) {
    setHeldFor({revision: draft.revision, restarts: draft.restarts});
    setHeld(heldFor.restarts === draft.restarts && concepts ? heldOver(held, concepts, draft.saved) : NOTHING_HELD);
    setNotKept(NO_PROBLEM);
  }
  // Of a limit only what is not whole is held. Here, not in the event: a date typed in part is told as its box is left.
  if (closing) {
    setClosing(false);
    setHeld(NOTHING_HELD);
    if (concepts) setNotKept(problems);
  } else if (panelOpen && notKept !== NO_PROBLEM) setNotKept(NO_PROBLEM);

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
  // A field asked for from inside the panel took the person away: it is done. Left by Back, the panel waits.
  const [wasVisible, setWasVisible] = useState(visible);
  if (wasVisible !== visible) {
    setWasVisible(visible);
    if (!visible && fieldAskedIn(location.state)) {
      setPanelOpen(false);
      setMore(false);
      setToFocus(null);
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
    setClosing(true);
  };
  const query = useProtocolQuery(doc, draft.saved?.row_version ?? null, draft.page !== undefined);
  // Here, not in the pane: the pane goes with *Start over*.
  const off = useSaveOff(doc, draft, query);
  const saving = useSaveSearch(doc, draft, {written: query.data?.written, off}, visible);
  const stateId = useId();
  const mayEdit = canEdit || (concepts !== null && draft.page?.can_review === true);

  return (
    // The strategy's columns and its bar ask this one box for the width: they turn together.
    <div hidden={!visible} className="@container/strategy flex min-h-0 flex-1 flex-col">
      {/* It scrolls by itself, and the results pane measures its own height from it. On paper both are as high as what they hold. */}
      <div
        ref={container}
        className={cn(
          'min-h-0 flex-1 overflow-y-auto outline-hidden [container-type:size] print:overflow-visible print:[container-type:normal]',
          // The ground its blocks stand on. In dark the blocks are the lighter ones already.
          draft.document && 'bg-muted/50 dark:bg-background print:bg-transparent',
        )}
      >
        {/* Without a strategy, a column to read; with one, the whole width. */}
        <div className={cn(starting && 'mx-auto max-w-4xl space-y-1.5 py-4 @[40rem]/strategy:px-4 @[40rem]/strategy:py-8')}>
          <PlanLine
            doc={doc}
            concepts={concepts}
            loading={loading}
            onEdit={mayEdit ? () => setPanelOpen(true) : undefined}
            editRef={editButton}
          />
          <div role="status" className="px-2 text-[13px] text-muted-foreground @[56rem]/strategy:px-4">
            {notKept.dates && <p className="pt-1">{t('protocolSearch', 'datesNotKept')}</p>}
            {notKept.languages && <p className="pt-1">{t('protocolSearch', 'languagesNotKept')}</p>}
          </div>
          <StrategyView
            projectId={doc.projectId}
            draft={draft}
            visible={visible}
            question={question}
            textUnsaved={textUnsaved}
            protocolQuery={query}
            onWrite={canEdit ? () => goTo('search_strategy') : undefined}
            onWriteQuestion={canEdit ? () => goTo(question === 'saved' ? FIRST_PART : QUESTION) : undefined}
            onUnfinished={onUnfinished}
            protocolSlot={
              <>
                <ProtocolState id={stateId} draft={draft} query={query} visible={visible} region={region} />
                {draft.document && (
                  <SaveToProtocol
                    doc={doc}
                    draft={draft}
                    off={off}
                    saving={saving}
                    stateId={stateId}
                    buttonRef={saveButton}
                    goTo={goTo}
                    onAmend={onAmend}
                  />
                )}
              </>
            }
            barSlot={barSlot}
          />
        </div>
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
      <div ref={setBarSlot} className="shrink-0" />
    </div>
  );
}
