/** The search strategy: the ways in, the document, how its saving goes, a conflict, and PubMed beside it. */
import {useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ConceptList} from '@/components/search/strategy/ConceptList';
import {LimitsSection} from '@/components/search/strategy/LimitsSection';
import {PeerReview} from '@/components/search/strategy/PeerReview';
import {ReusedSources} from '@/components/search/strategy/ReusedSources';
import {StrategyCheckPane} from '@/components/search/strategy/StrategyCheckPane';
import {StartOverDialog} from '@/components/search/strategy/StartOverDialog';
import {StrategyColumns} from '@/components/search/strategy/StrategyColumns';
import {StrategyConflictDialog} from '@/components/search/strategy/StrategyConflictDialog';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {StrategyStart} from '@/components/search/strategy/StrategyStart';
import {TextStrategyEditor} from '@/components/search/strategy/TextStrategyEditor';
import {TotalBar} from '@/components/search/strategy/TotalBar';
import {Button} from '@/components/ui/button';
import {useConceptCounts} from '@/hooks/search/useConceptCounts';
import {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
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
import {isRateLimited, runErrorMessage, splitAdvice, strategyReadMessage, strategySaveMessage} from '@/lib/search/searchErrors';
import {conceptsWithTerm, newBlocksStrategy} from '@/lib/search/strategyDocument';

interface StrategyViewProps {
  projectId: string;
  draft: StrategyDraft;
  visible: boolean;
  /** Opens the protocol's own field, to write the strategy there. Absent for who cannot edit the protocol. */
  onWrite?: () => void;
  /** The protocol page has a review question that is not saved yet. */
  questionUnsaved: boolean;
  /** A box here holds a text that cannot be saved yet, or no longer does. */
  onUnfinished: OnUnfinished;
  /** What the protocol has of it: under the total, or under the start screen while there is no strategy. */
  protocolSlot?: ReactNode;
  /** Beside a strategy the slot holds the filled button of the view. */
  primaryInSlot?: boolean;
  /** Where the bar with the total is drawn: under what scrolls. */
  barSlot: HTMLElement | null;
}

/** Outside the component: there the React Compiler reads a call named `use...` as a hook. */
const takeTheirs = (draft: StrategyDraft) => draft.useTheirs();

export function StrategyView(props: StrategyViewProps) {
  const {projectId, draft, visible, onWrite, questionUnsaved, onUnfinished, protocolSlot, primaryInSlot, barSlot} = props;
  const {page, document: strategyDocument, saved, state, conflict, revision} = draft;
  // *Paste a PubMed query*: an editor with no document until a good query is in it.
  const [pasting, setPasting] = useState<number | null>(null);
  const [startingOver, setStartingOver] = useState(false);
  // The conflict whose dialog was closed without a choice.
  const [dismissed, setDismissed] = useState<StrategyDraft['conflict']>(null);
  // The concept that the person opened: `undefined` while nobody chose, `null` once they closed it.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  // The colours, for as long as this page is open: stored nowhere.
  const [hues, setHues] = useState(NO_HUES);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const pane = useRef<HTMLElement>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const run = useRunPubmedQuery(projectId, {
    why: (error) => runErrorMessage(error, splitAdvice(strategyDocument)),
    visible,
  });

  // Only the stored version is checked, counted and run: never a half-saved draft. A viewer asks nothing.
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
  const writing = strategyDocument !== null || pasting === revision;
  const focusRoot = () => focusableUntilBlur(root.current);
  const status =
    state === 'saving' || state === 'waiting'
      ? t('strategy', 'saving')
      : state !== 'saved' || draft.unsaved
        ? t('strategy', 'notSaved')
        : saved && strategyDocument
          ? t('strategy', 'savedNow')
          : t('strategy', 'noStrategy');

  return (
    // Long text without spaces wraps anywhere, so that no column grows past the view.
    <div ref={root} className="space-y-3 p-2 text-[13px] wrap-anywhere">
      {!canReview && <p className="max-w-[36em] text-muted-foreground">{t('strategy', 'readOnly')}</p>}
      {conflict && (
        <div role="status" className="flex max-w-[36em] flex-wrap items-center gap-x-2 text-destructive">
          <p>{t('strategy', 'conflictBar')}</p>
          <Button ref={bar} variant="outline" size="xs" onClick={() => setDismissed(null)}>
            {t('strategy', 'conflictOpen')}
          </Button>
        </div>
      )}
      {!writing && canReview ? (
        <StrategyStart
          disabled={conflict !== null}
          onBuild={() => {
            draft.edit(newBlocksStrategy(page.concepts));
            focusRoot()?.focus();
          }}
          onPaste={() => setPasting(revision)}
          onWrite={onWrite}
          fromQuestion={page.concepts.length > 0}
          questionUnsaved={questionUnsaved}
        />
      ) : (
        <>
          <div className="flex max-w-[36em] flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <div ref={statusLine} role="status" className="min-w-0 text-muted-foreground">
                <p>{canReview ? status : !writing && t('strategy', 'noStrategy')}</p>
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
            {canReview && strategyDocument && (
              <Button
                variant="ghost"
                size="sm"
                // Not during a run: the pane that says how it ended goes with the document.
                disabled={conflict !== null || run.isBusy}
                onClick={() => {
                  opener.current = focusedOpener();
                  setStartingOver(true);
                }}
              >
                {t('strategy', 'startOver')}
              </Button>
            )}
          </div>
          <StrategyColumns
            pane={
              strategyDocument && (
                <StrategyCheckPane
                  projectId={projectId}
                  draft={draft}
                  signs={signs}
                  savedSigns={conceptSigns(saved?.document ?? null, nextHues)}
                  check={check}
                  run={run}
                  queryText={queryText}
                  counts={counts}
                  canReview={canReview}
                  visible={visible}
                  onUnfinished={onUnfinished}
                  protocolSlot={protocolSlot}
                  primaryInSlot={primaryInSlot}
                  paneRef={pane}
                />
              )
            }
          >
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
                // The pane says it of the total.
                quotaSpent={figures.quotaSpent && !isRateLimited(check.failed)}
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
              writing && (
                <TextStrategyEditor
                  key={revision}
                  document={textDocument}
                  saved={saved}
                  readOnly={!canReview || conflict !== null}
                  autoFocus={pasting === revision}
                  onEdit={draft.edit}
                  onRefused={draft.holdText}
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
            {strategyDocument && (
              <ReusedSources
                // Not remounted with `revision`: a source half written is the person's own over any version.
                document={strategyDocument}
                canReview={canReview}
                locked={conflict !== null}
                onEdit={draft.edit}
                onUnfinished={onUnfinished}
              />
            )}
            {strategyDocument && (
              <PeerReview
                // As the sources: a review half written stays over any version.
                document={strategyDocument}
                saved={saved}
                unsaved={draft.unsaved}
                canReview={canReview}
                locked={conflict !== null}
                onEdit={draft.edit}
                onUnfinished={onUnfinished}
              />
            )}
          </StrategyColumns>
        </>
      )}
      {!strategyDocument && protocolSlot}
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
          setPasting(null);
          setChosen(undefined);
          draft.startOver();
        }}
        onCloseAutoFocus={(event) =>
          returnFocus(event, opener.current, () => root.current?.querySelector<HTMLElement>('[data-start-build]'))
        }
      />
      {conflict && (
        <StrategyConflictDialog
          conflict={conflict}
          // Not over the other view: the bar waits here.
          open={visible && dismissed !== conflict}
          onClose={() => setDismissed(conflict)}
          onUseTheirs={() => {
            setPasting(null);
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
