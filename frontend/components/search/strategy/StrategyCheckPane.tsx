/** What PubMed says of the saved query, all concepts together, and the run of it as a search of the project. */
import {ChevronRight} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useRef} from 'react';

import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {PubmedCredit} from '@/components/search/PubmedCredit';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {runLabel} from '@/lib/search/sources';
import type {PubmedSearchStarted} from '@/services/searchService';

/** A check saves nothing: an unanswered one is only not checked. */
function checkFailure(error: Error): string {
  const unanswered = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return unanswered ? t('strategy', 'notChecked') : searchErrorMessage(error);
}

interface StrategyCheckPaneProps {
  draft: StrategyDraft;
  check: StrategyCheck;
  /** The saved query being asked about; `null`: nothing to ask. */
  queryText: string | null;
  counts: TermCounts;
  canReview: boolean;
  /** Held by the view: a run must not go with the pane. */
  run: ReturnType<typeof useRunPubmedQuery>;
  onStarted: (started: PubmedSearchStarted) => void;
}

export function StrategyCheckPane(props: StrategyCheckPaneProps) {
  const {draft, check, queryText, counts, canReview, run, onStarted} = props;
  const titleId = useId();
  const reasonId = useId();
  const {saved} = draft;
  const {result, failed, checking} = check;
  // The answer outlives the render that sent the run: it goes to the latest handler.
  const started = useRef(onStarted);
  useEffect(() => {
    started.current = onStarted;
  });

  // What was said of a run is over once the person starts to edit again. Never while it is
  // in flight: `reset` would drop its outcome.
  const dropAnswer = useEffectEvent(() => {
    if (!run.isBusy) run.reset();
  });
  const editing = draft.state !== 'saved';
  useEffect(() => {
    if (editing) dropAnswer();
  }, [editing]);

  const outdated = result !== undefined && (draft.unsaved || check.askedText !== queryText);
  const reason = draft.unsaved
    ? 'runClosedUnsaved'
    : outdated || checking
      ? 'runClosedUnchecked'
      : result && result.count > result.limit
        ? 'runClosedTooMany'
        : null;

  const send = () => {
    if (!saved) return;
    run.mutate(
      {query: saved.query_text, strategyVersion: saved.row_version},
      {
        onSuccess: (search) => started.current(search),
        onError: (error) => {
          if (error instanceof ApiError && error.code === 'STRATEGY_CHANGED') draft.reload();
        },
      },
    );
  };

  return (
    <aside
      aria-labelledby={titleId}
      // First in one column; second and in sight beside the concepts.
      className="order-first min-w-0 max-w-[36em] space-y-2 @[56.25rem]/strategy:sticky @[56.25rem]/strategy:top-2 @[56.25rem]/strategy:order-none"
    >
      <h2 id={titleId} className={SECTION_HEADING}>
        {t('strategy', 'paneTitle')}
      </h2>
      {canReview && queryText === null && (
        <p className="text-muted-foreground">{t('strategy', 'nothingToCheck')}</p>
      )}
      {checking && (
        <p role="status" className="text-muted-foreground">
          {t('search', 'checking')}
        </p>
      )}
      {result && <PubmedCheckResult result={result} askedAt={check.askedAt} outdated={outdated} />}
      {failed && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p role="status" className="text-foreground">
            {checkFailure(failed)}
          </p>
          <Button variant="ghost" size="xs" onClick={check.checkAgain}>
            {t('strategy', 'checkAgain')}
          </Button>
        </div>
      )}
      {canReview && counts.anyUncounted && (
        <Button variant="ghost" size="xs" onClick={counts.countAgain}>
          {t('strategy', 'countAgain')}
        </Button>
      )}
      {saved?.query_text && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className="group -ml-2 text-muted-foreground">
              <ChevronRight
                className="transition-transform group-data-[state=open]:rotate-90"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {t('search', 'showQuery')}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words">{saved.query_text}</p>
          </CollapsibleContent>
        </Collapsible>
      )}
      {run.error && (
        <p role="alert" className="break-words text-destructive">
          {searchErrorMessage(run.error)}
        </p>
      )}
      {canReview && queryText !== null && result && (
        <div className="space-y-1">
          <Button
            size="sm"
            disabled={reason !== null}
            // aria-disabled while busy: a disabled button would drop the focus it holds.
            aria-disabled={run.isBusy}
            aria-describedby={reason ? reasonId : undefined}
            onClick={send}
          >
            {runLabel(result.count, run.isBusy)}
          </Button>
          {reason && (
            <p id={reasonId} className="text-muted-foreground">
              {t('strategy', reason)}
            </p>
          )}
        </div>
      )}
      {canReview && (
        <>
          <p className="text-muted-foreground">{t('search', 'sentToPubmed')}</p>
          <PubmedCredit />
        </>
      )}
    </aside>
  );
}
