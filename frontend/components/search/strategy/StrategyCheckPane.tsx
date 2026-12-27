/** What PubMed says of the saved query, all concepts together, and the run of it as a search of the project. */
import {ChevronRight} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useLayoutEffect, useRef, type ReactNode, type RefObject} from 'react';

import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {PubmedCredit} from '@/components/search/PubmedCredit';
import {KnownArticles} from '@/components/search/strategy/KnownArticles';
import {PubmedRecords} from '@/components/search/strategy/PubmedRecords';
import {QueryText} from '@/components/search/strategy/QueryText';
import {LINE_LINK} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {isOutdated, type StrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import type {ConceptSign} from '@/lib/search/conceptSigns';
import {wordFinder} from '@/lib/search/conceptWords';
import {checkFailureMessage, isStrategyChanged, runErrorMessage, splitAdvice} from '@/lib/search/searchErrors';
import {runLabel} from '@/lib/search/sources';
import {conceptsWithTerm, hasQuery} from '@/lib/search/strategyDocument';

interface StrategyCheckPaneProps {
  projectId: string;
  draft: StrategyDraft;
  /** Of the draft, as the names of its concepts are. */
  signs: ConceptSign[];
  /** Of the saved strategy, as its records and its query are. */
  savedSigns: ConceptSign[];
  check: StrategyCheck;
  /** The saved query being asked about; `null`: nothing to ask. */
  queryText: string | null;
  /** `closed`: why *Count again* cannot be pressed now, or `null`. */
  counts: TermCounts & {closed: string | null};
  canReview: boolean;
  /** The Search view is on screen: hidden, no records are asked for. */
  visible: boolean;
  /** Held by the view: a run must not go with the pane. */
  run: ReturnType<typeof useRunPubmedQuery>;
  onUnfinished: OnUnfinished;
  /** Drawn under the total, above the run. */
  protocolSlot?: ReactNode;
  /** The slot holds the filled button: the run is the second one. */
  primaryInSlot?: boolean;
  paneRef: RefObject<HTMLElement | null>;
}

/** A row that may go with the focus in it: the pane takes it first. */
function FocusHandedOn({paneRef, children}: {paneRef: RefObject<HTMLElement | null>; children: ReactNode}) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = row.current;
    // Runs while the row is still in the page.
    return () => {
      if (node?.contains(document.activeElement)) focusableUntilBlur(paneRef.current)?.focus();
    };
  }, [paneRef]);
  return (
    <div ref={row} className="flex flex-wrap items-center gap-x-2">
      {children}
    </div>
  );
}

export function StrategyCheckPane(props: StrategyCheckPaneProps) {
  const {projectId, draft, signs, savedSigns, check, queryText, counts, canReview, visible, run} = props;
  const {onUnfinished, protocolSlot, primaryInSlot, paneRef} = props;
  const titleId = useId();
  const reasonId = useId();
  const limitId = useId();
  const countsId = useId();
  const outdatedId = useId();
  const {document, saved} = draft;
  const {result, failed, checking} = check;
  const blocks = document?.mode === 'blocks';
  const split = splitAdvice(document);
  const savedDocument = saved?.document ?? null;
  const find = wordFinder(savedDocument?.mode === 'blocks' ? savedDocument.concepts : []);
  const withTerm = conceptsWithTerm(savedDocument);
  const guardedNavigate = useGuardedNavigate();

  // What was said of a run is over once the person starts to edit again. Never while it is
  // in flight: `reset` would drop its outcome.
  const dropAnswer = useEffectEvent(() => {
    if (!run.isBusy) run.reset();
  });
  const editing = draft.state !== 'saved';
  useEffect(() => {
    if (editing) dropAnswer();
  }, [editing]);

  const outdated = isOutdated(check, queryText, draft.unsaved);
  const reason = draft.unsaved
    ? 'runClosedUnsaved'
    : outdated || checking
      ? 'runClosedUnchecked'
      : null;
  // Said with the count, once: *Run* only points at it.
  const tooMany = reason === null && result !== undefined && result.count > result.limit;
  /** These buttons go as they are pressed: the pane takes the focus first. */
  const askAgain = (ask: () => void) => {
    focusableUntilBlur(paneRef.current)?.focus();
    ask();
  };

  const send = () => {
    if (!saved) return;
    run.mutate(
      {query: saved.query_text, strategyVersion: saved.row_version},
      {
        onError: (error) => {
          if (isStrategyChanged(error)) draft.reload();
        },
      },
    );
  };

  return (
    <aside
      ref={paneRef}
      aria-labelledby={titleId}
      // Under the concepts in one column; beside them it stays in sight, never taller than the
      // view it scrolls in. The padding keeps focus rings inside what scrolls.
      className="min-w-0 max-w-[36em] space-y-2 @[56rem]/strategy:sticky @[56rem]/strategy:top-2 @[56rem]/strategy:-ml-2 @[56rem]/strategy:max-h-[calc(100cqh-1rem)] @[56rem]/strategy:overflow-y-auto @[56rem]/strategy:py-1 @[56rem]/strategy:pl-2 @[56rem]/strategy:pr-1"
    >
      <h2 id={titleId} className={SECTION_HEADING}>
        {t('strategy', blocks ? 'paneTitle' : 'paneTitleText')}
      </h2>
      {!canReview && <p className="text-muted-foreground">{t('protocolSearch', 'onlyReviewers')}</p>}
      {canReview && queryText === null && !hasQuery(document) && (
        <p className="text-muted-foreground">{t('strategy', 'nothingToCheck')}</p>
      )}
      {checking && (
        <p role="status" className="text-muted-foreground">
          {t('strategy', 'checkingPubmed')}
        </p>
      )}
      {result && (
        <PubmedCheckResult
          result={result}
          askedAt={check.askedAt}
          outdated={outdated ? t('strategy', 'resultOutdated') : null}
          outdatedId={outdatedId}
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
      {protocolSlot}
      {canReview && counts.canCountAgain && (
        <FocusHandedOn paneRef={paneRef}>
          <Button
            variant="ghost"
            size="xs"
            // Not disabled: it can hold the focus.
            aria-disabled={counts.closed !== null}
            aria-describedby={counts.closed !== null ? countsId : undefined}
            onClick={() => {
              if (counts.closed === null) askAgain(counts.countAgain);
            }}
          >
            {t('strategy', 'countAgain')}
          </Button>
          {counts.closed !== null && (
            <p id={countsId} className="text-muted-foreground">
              {counts.closed}
            </p>
          )}
        </FocusHandedOn>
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
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">
              <QueryText document={saved.document} queryText={saved.query_text} signs={savedSigns} />
            </p>
          </CollapsibleContent>
        </Collapsible>
      )}
      {canReview && run.error && (
        <p role="alert" className="text-destructive">
          {runErrorMessage(run.error, split)}
        </p>
      )}
      {canReview && queryText !== null && result && !failed && (
        <div className="space-y-1">
          <Button
            size="sm"
            variant={primaryInSlot ? 'outline' : 'default'}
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
      {canReview && run.data && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p role="status" className="text-foreground">
            {run.data.import_status === 'failed' ? t('search', 'savedNotStarted') : t('protocolSearch', 'searchSaved')}
          </p>
          <Button variant="link" size="xs" className={LINE_LINK} onClick={() => guardedNavigate(`/projects/${projectId}?tab=search`)}>
            {t('protocolSearch', 'goToSources')}
          </Button>
        </div>
      )}
      <KnownArticles projectId={projectId} draft={draft} signs={signs} canReview={canReview} onUnfinished={onUnfinished} />
      {canReview && (
        <>
          <PubmedRecords
            projectId={projectId}
            check={check}
            queryText={queryText}
            outdated={outdated}
            outdatedId={outdatedId}
            visible={visible}
            find={find}
            signs={savedSigns}
            keySigns={savedSigns.filter(({id}) => withTerm.includes(id))}
          />
          <p className="text-muted-foreground">{t('strategy', 'sentToPubmed')}</p>
          <PubmedCredit />
        </>
      )}
    </aside>
  );
}
