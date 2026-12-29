/** The search strategy: the ways in, the document, how its saving goes, a conflict, and PubMed beside it. */
import {useId, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';

import {ErrorState} from '@/components/patterns/ErrorState';
import {FieldHint} from '@/components/patterns/FieldHint';
import {BLOCK} from '@/components/search/strategy/block';
import {ConceptList} from '@/components/search/strategy/ConceptList';
import {LimitsSection} from '@/components/search/strategy/LimitsSection';
import {ReportNotes} from '@/components/search/strategy/ReportNotes';
import {StrategyCheckPane} from '@/components/search/strategy/StrategyCheckPane';
import {StartOverDialog} from '@/components/search/strategy/StartOverDialog';
import {StrategyColumns} from '@/components/search/strategy/StrategyColumns';
import {StrategyConflictDialog} from '@/components/search/strategy/StrategyConflictDialog';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {StrategyReader} from '@/components/search/strategy/StrategyReader';
import {StrategyStart, type QuestionState} from '@/components/search/strategy/StrategyStart';
import {TextStrategyEditor} from '@/components/search/strategy/TextStrategyEditor';
import {TotalBar} from '@/components/search/strategy/TotalBar';
import {Button} from '@/components/ui/button';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useConceptCounts} from '@/hooks/search/useConceptCounts';
import type {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import {isOutdated, useStrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useSuggestions} from '@/hooks/search/useSuggestions';
import {useTermCounts} from '@/hooks/search/useTermCounts';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {focusableUntilBlur, focusedOpener, returnFocus} from '@/lib/dialogOpener';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {assignHues, NO_HUES} from '@/lib/search/conceptHues';
import {conceptSigns} from '@/lib/search/conceptSigns';
import {isRateLimited, strategyReadMessage, strategySaveMessage} from '@/lib/search/searchErrors';
import {conceptsWithTerm, inPlaceOf, newBlocksStrategy} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';

interface StrategyViewProps {
  projectId: string;
  draft: StrategyDraft;
  visible: boolean;
  /** Opens the protocol's own field, to write the strategy there. Absent for who cannot edit the protocol. */
  onWrite?: () => void;
  /** Opens the protocol where the question, or its parts, are written. Absent as `onWrite`. */
  onWriteQuestion?: () => void;
  question: QuestionState;
  /** The protocol's search text has edits that are not saved. */
  textUnsaved: boolean;
  /** What the protocol has of the search. */
  protocolQuery: ReturnType<typeof useProtocolQuery>;
  /** A box here holds a text that cannot be saved yet, or no longer does. */
  onUnfinished: OnUnfinished;
  /** What the protocol has of it: under the total, or under the title of the start screen while there is no strategy. */
  protocolSlot?: ReactNode;
  /** Where the bar with the total is drawn: under what scrolls. */
  barSlot: HTMLElement | null;
}

/** Outside the component: there the React Compiler reads a call named `use...` as a hook. */
const takeTheirs = (draft: StrategyDraft) => draft.useTheirs();

export function StrategyView(props: StrategyViewProps) {
  const {projectId, draft, visible, onWrite, onWriteQuestion, question, textUnsaved, protocolQuery, onUnfinished, protocolSlot, barSlot} = props;
  const {page, document: strategyDocument, saved, state, conflict, revision} = draft;
  const conflictId = useId();
  const titleId = useId();
  const [startingOver, setStartingOver] = useState(false);
  // The conflict whose dialog was closed without a choice.
  const [dismissed, setDismissed] = useState<StrategyDraft['conflict']>(null);
  // The concept that the person opened: `undefined` while nobody chose, `null` once they closed it.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  // The colours, for as long as this page is open: stored nowhere.
  const [hues, setHues] = useState(NO_HUES);
  // Where the text editor draws its note: among the notes for the report.
  const [noteSlot, setNoteSlot] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const pane = useRef<HTMLElement>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // Only the stored version is checked and counted: never a half-saved draft. A viewer asks nothing.
  const canAsk = page?.can_review === true;
  const queryText = (canAsk && strategyDocument && saved?.query_text) || null;
  const check = useStrategyCheck(projectId, queryText);
  const settled = !check.checking && (check.failed !== null || check.askedText === queryText);
  // A draft on its way to the server is counted once it is there; one that failed or conflicts is not.
  const onItsWay = draft.unsaved ? state === 'waiting' || state === 'saving' : queryText !== null;
  const asking = !canAsk || !onItsWay ? 'never' : !draft.unsaved && settled ? 'now' : 'soon';
  const termCounts = useTermCounts(
    projectId,
    strategyDocument?.mode === 'blocks' ? strategyDocument.concepts.flatMap((concept) => concept.terms) : [],
    asking,
  );
  const figures = useConceptCounts(projectId, {
    saved,
    unsaved: draft.unsaved ? strategyDocument : null,
    conceptIds: conceptsWithTerm(strategyDocument),
    asking,
    visible,
    onChanged: draft.reload,
  });
  // One *Count again* for both.
  const counts = {
    countOf: termCounts.countOf,
    canCountAgain: termCounts.canCountAgain || figures.canCountAgain,
    closed: figures.reading ? t('strategy', 'countClosedReading') : null,
    countAgain() {
      termCounts.countAgain();
      figures.countAgain();
    },
  };

  const concepts = strategyDocument?.mode === 'blocks' ? strategyDocument.concepts : null;
  const nextHues = assignHues(hues, revision, concepts ?? []);
  if (nextHues !== hues) setHues(nextHues);
  const signs = conceptSigns(strategyDocument, nextHues);
  // By its id, never its place: another version may reorder them, or lack it.
  const openId =
    chosen === null ? null : ((concepts?.find(({id}) => id === chosen) ?? concepts?.[0])?.id ?? null);
  // After a changed strategy it is read again: the next press is about the version then on screen.
  const suggestions = useSuggestions(projectId, visible && canAsk && concepts !== null, draft.reload);
  // A concept with a run open says it itself.
  const suggestionsUnread =
    suggestions.available && suggestions.loadError !== null && !concepts?.some(({id}) => suggestions.lostSight(id));

  if (!page) {
    return (
      <div className="p-2 text-[13px]">
        {draft.loadError ? (
          <ErrorState
            title={t('strategy', 'loadErrorTitle')}
            message={strategyReadMessage(draft.loadError)}
            onRetry={draft.reload}
          />
        ) : (
          <StrategySkeleton />
        )}
      </div>
    );
  }

  const canReview = page.can_review;
  const textDocument = strategyDocument?.mode === 'text' ? strategyDocument : null;
  const strategyName = t('strategy', concepts ? 'conceptsTitle' : 'queryTitle');
  const focusRoot = () => focusableUntilBlur(root.current);
  const status =
    state === 'saving' || state === 'waiting'
      ? t('strategy', 'saving')
      : state !== 'saved' || draft.unsaved
        ? t('strategy', 'notSaved')
        : t('strategy', 'savedNow');

  return (
    // Long text without spaces wraps anywhere, so that no column grows past the view.
    <div ref={root} className="space-y-3 p-2 text-[13px] wrap-anywhere @[56rem]/strategy:px-4">
      {!canReview && strategyDocument && <p className="max-w-[36em] text-muted-foreground">{t('strategy', 'readOnly')}</p>}
      {conflict && (
        <div role="status" className="flex max-w-[36em] flex-wrap items-center gap-x-2 text-destructive">
          <p id={conflictId}>{t('strategy', 'conflictBar')}</p>
          <Button ref={bar} variant="outline" size="xs" onClick={() => setDismissed(null)}>
            {t('strategy', 'conflictOpen')}
          </Button>
        </div>
      )}
      {!strategyDocument ? (
        canReview ? (
          <StrategyStart
            parts={page.concepts}
            protocol={protocolQuery.data}
            reading={protocolQuery.isPending}
            question={question}
            textUnsaved={textUnsaved}
            startedOver={saved !== null}
            disabled={conflict !== null}
            disabledBy={conflictId}
            visible={visible}
            region={focusRoot}
            notice={protocolSlot}
            onBuild={(parts) => {
              draft.edit(newBlocksStrategy(parts));
              focusRoot()?.focus();
            }}
            onUseText={(query_text) => {
              draft.edit({version: 1, mode: 'text', query_text, limits_note: null, known_articles: [], reused: []});
              // After the edit, which is over the version the text was typed on.
              draft.holdText(false);
              focusRoot()?.focus();
            }}
            onUseProtocol={(document) => {
              draft.replace(inPlaceOf(saved?.document ?? null, document));
              focusRoot()?.focus();
            }}
            onHold={draft.holdText}
            onWrite={onWrite}
            onWriteQuestion={onWriteQuestion}
          />
        ) : (
          <StrategyReader
            protocolText={protocolQuery.data ? (protocolQuery.data.query_text ?? protocolQuery.data.protocol_text) : ''}
            reading={protocolQuery.isPending}
            parts={page.concepts}
            notice={protocolSlot}
          />
        )
      ) : (
        <>
          <StrategyColumns
            pane={
              strategyDocument && (
                <StrategyCheckPane
                  projectId={projectId}
                  draft={draft}
                  signs={signs}
                  savedSigns={conceptSigns(saved?.document ?? null, nextHues)}
                  check={check}
                  queryText={queryText}
                  counts={counts}
                  canReview={canReview}
                  visible={visible}
                  onUnfinished={onUnfinished}
                  protocolSlot={protocolSlot}
                  paneRef={pane}
                />
              )
            }
          >
            <section aria-labelledby={titleId} className={cn(BLOCK, 'space-y-3')}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <div className="flex items-center gap-1">
                    <h2 id={titleId} className={SECTION_HEADING}>
                      {strategyName}
                    </h2>
                    <FieldHint label={strategyName} hint={t('strategy', concepts ? 'conceptsHint' : 'queryHint')} />
                  </div>
                  <div ref={statusLine} role="status" className="min-w-0 text-muted-foreground">
                    <p>{canReview && status}</p>
                    {state === 'failed' && <p className="text-destructive">{strategySaveMessage(draft.failure)}</p>}
                  </div>
                  {state === 'failed' && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        // This button goes as it is pressed: the line that says how the save goes takes the focus.
                        focusableUntilBlur(statusLine.current)?.focus();
                        draft.retry();
                      }}
                    >
                      {t('strategy', 'retry')}
                    </Button>
                  )}
                </div>
                {canReview && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={conflict !== null}
                    onClick={() => {
                      opener.current = focusedOpener();
                      setStartingOver(true);
                    }}
                  >
                    {t('strategy', 'startOver')}
                  </Button>
                )}
              </div>
              {strategyDocument?.mode === 'blocks' ? (
                <ConceptList
                  key={revision}
                  projectId={projectId}
                  document={strategyDocument}
                  signs={signs}
                  page={page}
                  saved={saved}
                  countOf={counts.countOf}
                  figureOf={figures.figureOf}
                  // The pane says it of the total, and has the button it names.
                  quotaSpent={figures.quotaSpent && counts.canCountAgain && !isRateLimited(check.failed)}
                  suggestions={suggestions}
                  closed={
                    state === 'conflict' || state === 'failed' ? state : state !== 'saved' || draft.unsaved ? 'saving' : null
                  }
                  locked={conflict !== null}
                  visible={visible}
                  openId={openId}
                  onOpen={setChosen}
                  onEdit={draft.edit}
                  onUnfinished={onUnfinished}
                />
              ) : (
                textDocument && (
                  <TextStrategyEditor
                    key={revision}
                    document={textDocument}
                    saved={saved}
                    readOnly={!canReview || conflict !== null}
                    onEdit={draft.edit}
                    onRefused={draft.holdText}
                    noteSlot={noteSlot}
                  />
                )
              )}
              {canReview && concepts && suggestionsUnread && (
                <div role="alert" className="flex flex-wrap items-center gap-x-2">
                  <p className="text-destructive">{t('suggest', 'readFailed')}</p>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      // This button goes as the read starts.
                      focusRoot()?.focus();
                      suggestions.reload();
                    }}
                  >
                    {t('strategy', 'retry')}
                  </Button>
                </div>
              )}
              {strategyDocument?.mode === 'blocks' && (
                <LimitsSection
                  // Not with `revision`: a limit half written waits for the answer to a conflict.
                  key={`limits-${draft.restarts}`}
                  document={strategyDocument}
                  saved={saved}
                  revision={revision}
                  canReview={canReview}
                  locked={conflict !== null}
                  visible={visible}
                  onEdit={draft.edit}
                  onUnfinished={onUnfinished}
                />
              )}
            </section>
            <ReportNotes
              document={strategyDocument}
              saved={saved}
              unsaved={draft.unsaved}
              canReview={canReview}
              locked={conflict !== null}
              onEdit={draft.edit}
              onUnfinished={onUnfinished}
              limitsRef={setNoteSlot}
            />
          </StrategyColumns>
        </>
      )}
      {barSlot &&
        canReview &&
        strategyDocument &&
        createPortal(
          <TotalBar
            check={check}
            outdated={isOutdated(check, queryText, draft.unsaved)}
            onSee={() => {
              if (!pane.current) return;
              scrollIntoPane(pane.current, 'start');
              focusableUntilBlur(pane.current)?.focus({preventScroll: true});
            }}
          />,
          barSlot,
        )}
      <StartOverDialog
        // A dialog is not hidden with the view: it waits.
        open={visible && startingOver}
        onClose={() => setStartingOver(false)}
        onConfirm={() => {
          setStartingOver(false);
          setChosen(undefined);
          draft.startOver();
        }}
        onCloseAutoFocus={(event) =>
          returnFocus(event, opener.current, () => root.current?.querySelector<HTMLElement>('[data-start-build]:not(:disabled)') ?? focusRoot())
        }
      />
      {conflict && (
        <StrategyConflictDialog
          conflict={conflict}
          // Not over the other view: the bar waits here.
          open={visible && dismissed !== conflict}
          onClose={() => setDismissed(conflict)}
          onUseTheirs={() => {
            takeTheirs(draft);
            // The dialog goes with the conflict, before it can give the focus back itself.
            queueMicrotask(() => focusRoot()?.focus());
          }}
          onOpenAutoFocus={() => {
            opener.current = focusedOpener();
          }}
          // Closed without a choice: onto the bar, which is how it is opened again.
          onCloseAutoFocus={(event) => returnFocus(event, bar.current, () => opener.current)}
        />
      )}
    </div>
  );
}
