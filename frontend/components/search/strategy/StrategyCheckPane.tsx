/** What PubMed says of the saved query, all concepts together, and the run of it as a search of the project. */
import {ChevronRight} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useRef} from 'react';

import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {PubmedCredit} from '@/components/search/PubmedCredit';
import {KnownArticles} from '@/components/search/strategy/KnownArticles';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {checkFailureMessage, isStrategyChanged, runErrorMessage} from '@/lib/search/searchErrors';
import {runLabel} from '@/lib/search/sources';
import {hasQuery} from '@/lib/search/strategyDocument';
import type {PubmedSearchStarted} from '@/services/searchService';

interface StrategyCheckPaneProps {
  projectId: string;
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
  const {projectId, draft, check, queryText, counts, canReview, run, onStarted} = props;
  const titleId = useId();
  const reasonId = useId();
  const limitId = useId();
  const pane = useRef<HTMLElement>(null);
  const {document, saved} = draft;
  const {result, failed, checking} = check;
  const blocks = document?.mode === 'blocks';
  // A limit is how the block editor writes a range of dates: it takes no `[dp]`. One of dates
  // already there is not offered again, so it is replaced.
  const dated = document?.mode === 'blocks' && Boolean(document.limits?.dates);
  const split = blocks
    ? t('strategy', dated ? 'tooManySplitDated' : 'tooManySplitBlocks')
    : t('search', 'tooManySplit');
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
      : null;
  // Said with the count, once: *Run* only points at it.
  const tooMany = reason === null && result !== undefined && result.count > result.limit;
  /** These buttons go as they are pressed: the pane takes the focus first. */
  const askAgain = (ask: () => void) => {
    focusableUntilBlur(pane.current)?.focus();
    ask();
  };

  const send = () => {
    if (!saved) return;
    run.mutate(
      {query: saved.query_text, strategyVersion: saved.row_version},
      {
        onSuccess: (search) => started.current(search),
        onError: (error) => {
          if (isStrategyChanged(error)) draft.reload();
        },
      },
    );
  };

  return (
    <aside
      ref={pane}
      aria-labelledby={titleId}
      // First in one column; second and in sight beside the concepts, never taller than the
      // window under its 48px header. The padding keeps focus rings inside what scrolls.
      className="order-first min-w-0 max-w-[36em] space-y-2 @[56.25rem]/strategy:sticky @[56.25rem]/strategy:top-2 @[56.25rem]/strategy:order-none @[56.25rem]/strategy:-ml-2 @[56.25rem]/strategy:max-h-[calc(100dvh-4rem)] @[56.25rem]/strategy:overflow-y-auto @[56.25rem]/strategy:py-1 @[56.25rem]/strategy:pl-2 @[56.25rem]/strategy:pr-1"
    >
      <h2 id={titleId} className={SECTION_HEADING}>
        {t('strategy', blocks ? 'paneTitle' : 'paneTitleText')}
      </h2>
      {canReview && queryText === null && !hasQuery(document) && (
        <p className="text-muted-foreground">{t('strategy', 'nothingToCheck')}</p>
      )}
      {checking && (
        <p role="status" className="text-muted-foreground">
          {t('search', 'checking')}
        </p>
      )}
      {result && (
        <PubmedCheckResult
          result={result}
          askedAt={check.askedAt}
          outdated={outdated ? t('strategy', 'resultOutdated') : null}
          limitId={limitId}
          split={split}
        />
      )}
      {failed && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p role="status" className="text-foreground">
            {checkFailureMessage(failed)}
          </p>
          <Button variant="ghost" size="xs" onClick={() => askAgain(check.checkAgain)}>
            {t('strategy', 'checkAgain')}
          </Button>
        </div>
      )}
      {canReview && counts.canCountAgain && (
        <Button variant="ghost" size="xs" onClick={() => askAgain(counts.countAgain)}>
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
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">{saved.query_text}</p>
          </CollapsibleContent>
        </Collapsible>
      )}
      {canReview && run.error && (
        <p role="alert" className="text-destructive">
          {runErrorMessage(run.error, split)}
        </p>
      )}
      {canReview && queryText !== null && result && (
        <div className="space-y-1">
          <Button
            size="sm"
            disabled={reason !== null || tooMany}
            // aria-disabled while busy: a disabled button would drop the focus it holds.
            aria-disabled={run.isBusy}
            aria-describedby={reason ? reasonId : tooMany ? limitId : undefined}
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
      <KnownArticles projectId={projectId} draft={draft} canReview={canReview} />
      {canReview && (
        <>
          <p className="text-muted-foreground">{t('search', 'sentToPubmed')}</p>
          <PubmedCredit />
        </>
      )}
    </aside>
  );
}
