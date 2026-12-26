/** The Strategy view: the ways in, the document, how its saving goes, a conflict, and PubMed beside it. */
import {useRef, useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ConceptList} from '@/components/search/strategy/ConceptList';
import {LimitsSection} from '@/components/search/strategy/LimitsSection';
import {ReusedSources} from '@/components/search/strategy/ReusedSources';
import {StrategyCheckPane} from '@/components/search/strategy/StrategyCheckPane';
import {StartOverDialog} from '@/components/search/strategy/StartOverDialog';
import {StrategyConflictDialog} from '@/components/search/strategy/StrategyConflictDialog';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {StrategyStart} from '@/components/search/strategy/StrategyStart';
import {TextStrategyEditor} from '@/components/search/strategy/TextStrategyEditor';
import {Button} from '@/components/ui/button';
import {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useStrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useTermCounts} from '@/hooks/search/useTermCounts';
import {t} from '@/lib/copy';
import {focusableUntilBlur, focusedOpener, returnFocus} from '@/lib/dialogOpener';
import {newBlocksStrategy} from '@/lib/search/strategyDocument';
import type {PubmedSearchStarted} from '@/services/searchService';

interface StrategyViewProps {
  projectId: string;
  draft: StrategyDraft;
  visible: boolean;
  onLogSearch: () => void;
  /** A run made a search of the project. */
  onStarted: (started: PubmedSearchStarted) => void;
}

/** Outside the component: there the React Compiler reads a call named `use...` as a hook. */
const takeTheirs = (draft: StrategyDraft) => draft.useTheirs();

export function StrategyView({projectId, draft, visible, onLogSearch, onStarted}: StrategyViewProps) {
  const {page, document: strategyDocument, saved, state, conflict, revision} = draft;
  // *Paste a PubMed query*: an editor with no document until a good query is in it.
  const [pasting, setPasting] = useState<number | null>(null);
  const [startingOver, setStartingOver] = useState(false);
  // The conflict whose dialog was closed without a choice.
  const [dismissed, setDismissed] = useState<StrategyDraft['conflict']>(null);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const run = useRunPubmedQuery(projectId);

  // Only the stored version is checked, counted and run: never a half-saved draft. A viewer asks nothing.
  const canAsk = page?.can_review === true;
  const queryText = (canAsk && strategyDocument && saved?.query_text) || null;
  const check = useStrategyCheck(projectId, queryText);
  const settled = !check.checking && (check.failed !== null || check.askedText === queryText);
  const counts = useTermCounts(
    projectId,
    strategyDocument?.mode === 'blocks' ? strategyDocument.concepts.flatMap((concept) => concept.terms) : [],
    queryText !== null && !draft.unsaved && settled,
  );

  if (!page) {
    return (
      <div hidden={!visible} className="p-2 text-[13px]">
        {draft.loadFailed ? (
          <ErrorState
            title={t('strategy', 'loadErrorTitle')}
            message={t('search', 'loadErrorMessage')}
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
    <div ref={root} hidden={!visible} className="@container/strategy space-y-3 p-2 text-[13px]">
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
          onLogSearch={onLogSearch}
        />
      ) : (
        <>
          <div className="flex max-w-[36em] flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p role="status" className="text-muted-foreground">
                {canReview ? status : !writing && t('strategy', 'noStrategy')}
              </p>
              {state === 'failed' && (
                <Button variant="ghost" size="xs" onClick={draft.retry}>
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
          {/* One column, the pane first; two from 900 px of the view, the pane second. */}
          <div
            className={
              strategyDocument
                ? 'grid gap-4 @[56.25rem]/strategy:grid-cols-[minmax(0,36em)_minmax(0,1fr)] @[56.25rem]/strategy:items-start'
                : undefined
            }
          >
            <div className="min-w-0 space-y-4">
              {strategyDocument?.mode === 'blocks' ? (
                <ConceptList
                  key={revision}
                  projectId={projectId}
                  document={strategyDocument}
                  page={page}
                  saved={saved}
                  countOf={counts.countOf}
                  locked={conflict !== null}
                  onEdit={draft.edit}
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
              {strategyDocument?.mode === 'blocks' && (
                <LimitsSection
                  key={`limits-${revision}`}
                  document={strategyDocument}
                  canReview={canReview}
                  locked={conflict !== null}
                  onEdit={draft.edit}
                />
              )}
              {strategyDocument && (
                <ReusedSources
                  key={`reused-${revision}`}
                  document={strategyDocument}
                  canReview={canReview}
                  locked={conflict !== null}
                  onEdit={draft.edit}
                />
              )}
            </div>
            {strategyDocument && (
              <StrategyCheckPane
                projectId={projectId}
                draft={draft}
                check={check}
                run={run}
                queryText={queryText}
                counts={counts}
                canReview={canReview}
                onStarted={onStarted}
              />
            )}
          </div>
        </>
      )}
      <StartOverDialog
        open={startingOver}
        onClose={() => setStartingOver(false)}
        onConfirm={() => {
          setStartingOver(false);
          setPasting(null);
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
