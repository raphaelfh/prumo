/** What PubMed says of the saved query, all concepts together. It checks, counts and shows records; Sources imports. */
import {ChevronRight} from 'lucide-react';
import {useId, useLayoutEffect, useRef, type ReactNode, type RefObject} from 'react';

import {FieldHint} from '@/components/patterns/FieldHint';
import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {PubmedCredit} from '@/components/search/PubmedCredit';
import {DISCLOSURE_TRIGGER} from '@/components/search/disclosure';
import {KnownArticles} from '@/components/search/strategy/KnownArticles';
import {PubmedRecords} from '@/components/search/strategy/PubmedRecords';
import {QueryText} from '@/components/search/strategy/QueryText';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {SECTION_HEADING} from '@/components/ui/typography';
import {isOutdated, type StrategyCheck} from '@/hooks/search/useStrategyCheck';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import type {ConceptSign} from '@/lib/search/conceptSigns';
import {EARLIER} from '@/lib/search/earlier';
import {wordFinder} from '@/lib/search/conceptWords';
import {checkFailureMessage} from '@/lib/search/searchErrors';
import {conceptsWithTerm, hasQuery} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';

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
  onUnfinished: OnUnfinished;
  /** Drawn under the total. */
  protocolSlot?: ReactNode;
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

/** A text of the pane that is shown on demand. */
function PaneFold({label, children}: {label: string; children: ReactNode}) {
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="xs" className={DISCLOSURE_TRIGGER}>
          <ChevronRight
            className="transition-transform group-data-[state=open]:rotate-90"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {label}
        </Button>
      </CollapsibleTrigger>
      {/* Clear of the grey fill that the open button has. */}
      <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

export function StrategyCheckPane(props: StrategyCheckPaneProps) {
  const {projectId, draft, signs, savedSigns, check, queryText, counts, canReview, visible} = props;
  const {onUnfinished, protocolSlot, paneRef} = props;
  const titleId = useId();
  const countsId = useId();
  const outdatedId = useId();
  const {document, saved} = draft;
  const {result, failed, checking} = check;
  const blocks = document?.mode === 'blocks';
  const savedDocument = saved?.document ?? null;
  const find = wordFinder(savedDocument?.mode === 'blocks' ? savedDocument.concepts : []);
  const withTerm = conceptsWithTerm(savedDocument);
  const outdated = isOutdated(check, queryText, draft.unsaved);
  /** These buttons go as they are pressed: the pane takes the focus first. */
  const askAgain = (ask: () => void) => {
    focusableUntilBlur(paneRef.current)?.focus();
    ask();
  };

  return (
    <aside
      ref={paneRef}
      aria-labelledby={titleId}
      // Under the concepts in one column; beside them it stays in sight, never taller than the
      // view it scrolls in. The padding keeps focus rings inside what scrolls. In one column, with the bar
      // (`TotalBar`), it fills the pane, so that *See them* always brings its title to the top.
      className={cn(
        canReview && 'min-h-[100cqh] print:min-h-0',
        'min-w-0 space-y-3 @[56rem]/strategy:sticky @[56rem]/strategy:min-h-0 @[56rem]/strategy:top-2 @[56rem]/strategy:-ml-2 @[56rem]/strategy:max-h-[calc(100cqh-1rem)] @[56rem]/strategy:overflow-y-auto @[56rem]/strategy:-mt-1 @[56rem]/strategy:-mr-1 @[56rem]/strategy:py-1 @[56rem]/strategy:pl-2 @[56rem]/strategy:pr-1',
        '@[56rem]/strategy:print:static @[56rem]/strategy:print:max-h-none @[56rem]/strategy:print:overflow-visible',
      )}
    >
      <div className="space-y-2 rounded-lg bg-info/10 p-3 print:bg-transparent print:p-0 [@media(pointer:coarse)]:space-y-3">
        <div className="flex items-center gap-1">
          <h2 id={titleId} className={SECTION_HEADING}>
            {t('strategy', 'paneTitle')}
          </h2>
          <FieldHint label={t('strategy', 'paneTitle')} hint={t('strategy', 'paneHint')} />
        </div>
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
            overLimit={fill(t('strategy', 'overLimit'), {limit: result.limit.toLocaleString('en-US')})}
            withoutReading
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
        {result?.reading && (
          <PaneFold label={t('strategy', 'showReading')}>
            <p className={cn('max-h-64 overflow-y-auto whitespace-pre-wrap print:max-h-none', outdated && EARLIER)}>
              {result.reading}
            </p>
          </PaneFold>
        )}
        {saved?.query_text && (
          <PaneFold label={t('search', 'showQuery')}>
            {/* Its numbers are those of the saved concepts, which the headers may no longer have. Not said
                during an ordinary save: a line that comes and goes with each edit moves the page. */}
            {draft.held && (
              <p className="font-medium text-foreground">
                {/* Once a newer version was read, as in a conflict, the saved one is that. */}
                {t('strategy', saved.row_version < (draft.page?.strategy?.row_version ?? 0) ? 'queryLastRead' : 'queryIsSaved')}
              </p>
            )}
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap print:max-h-none">
              <QueryText document={saved.document} queryText={saved.query_text} signs={savedSigns} />
            </p>
          </PaneFold>
        )}
        {protocolSlot && (
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-border pt-2">
            {protocolSlot}
          </div>
        )}
      </div>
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
          <div className="space-y-1 px-3">
            <p className="max-w-[36em] text-muted-foreground">{t('strategy', blocks ? 'sentToBoth' : 'sentToPubmed')}</p>
            <PubmedCredit mesh={blocks} />
          </div>
        </>
      )}
    </aside>
  );
}
