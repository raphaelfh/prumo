/** In PubMed's row: the query on offer, its count and its run, and what the last press of that run said. */
import {useId, useLayoutEffect, useRef, type ReactNode} from 'react';

import {MayGo} from '@/components/search/MayGo';
import {STATE_AFTER_NAME, STATE_COLUMN} from '@/components/search/columns';
import {Button} from '@/components/ui/button';
import {useViewActive} from '@/contexts/ViewActiveContext';
import type {FreshSources} from '@/hooks/search/useFreshSources';
import type {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useSourceCheck} from '@/hooks/search/useSourceCheck';
import type {StrategyReading} from '@/hooks/search/useStrategyRead';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import {recordsText} from '@/lib/search/recordsText';
import {
  checkFailureMessage,
  plannedRunMessage,
  refusedCount,
  RunNotSent,
  searchErrorMessage,
  tooLargeMessage,
} from '@/lib/search/searchErrors';
import {runLabel} from '@/lib/search/sources';
import {notInProtocolYet} from '@/lib/search/updateNotes';
import {cn} from '@/lib/utils';

/** What could not be read. One place of the page says it, under `id`; every other one points there. */
export interface Unread {
  id: string;
  text: string;
  /** Reads again what failed; it runs nothing. */
  onRetry: () => void;
}

export interface PubmedPlanSource extends Pick<FreshSources, 'sources' | 'state'> {
  projectId: string;
  unread: Unread | null;
  /** The row is the place that says it. */
  saysUnread: boolean;
  /** The strategy in Search; it is only read here. */
  reading: StrategyReading;
  offer: QueryOnOffer | null;
  /** The person may save the strategy to the protocol; `null`: not known. */
  canSave: boolean | null;
  /** Held by the section: what a press said outlives the offer it was made on. */
  run: Pick<ReturnType<typeof useRunPubmedQuery>, 'isBusy' | 'error' | 'variables'>;
  /** A pasted query is running. */
  pasteBusy: boolean;
  /** The panel that is open: the one filled button is its own, and the one that takes a query runs in place of the row. */
  panel: 'paste' | 'register' | 'log' | null;
  onRun: (offer: QueryOnOffer) => void;
  /** Opens the Search view. */
  onSearch: () => void;
  /** Puts a text in the paste box, unchecked; `title` is what was pressed. */
  onOpenBox: (text: string, title: 'pasteOpen' | 'splitAndRun') => void;
}

interface PubmedPlanProps extends PubmedPlanSource {
  /** PubMed has no live run. */
  waiting: boolean;
  /** The state of a source that waits, once it is known. */
  waitingState: ReactNode;
  canReview: boolean;
  /** The id of the source's name. */
  nameId: string;
}

export function PubmedPlan(props: PubmedPlanProps) {
  const {projectId, sources, state, unread, saysUnread, reading, offer, canSave, run, pasteBusy, panel, onRun, onSearch, onOpenBox} = props;
  const {waiting, waitingState, canReview, nameId} = props;
  const {read} = sources;
  const id = useId();
  const isNarrow = useIsNarrow();
  const active = useViewActive();
  const offers = waiting && canReview;
  const saved = read?.origin === 'saved';
  const unsaved = offers && sources.answered && !saved && reading.unsaved;
  const check = useSourceCheck(projectId, offer, offers && active && state === 'fresh' && !unsaved);

  const refused = offer && run.variables?.query === offer.query ? refusedCount(run.error) : null;
  // The count of the saved version says nothing of a strategy edited since.
  const counted = unsaved ? undefined : (refused ?? check.result);
  const over = counted !== undefined && counted.count > counted.limit;
  const checking =
    offers && !unsaved && !counted && (check.checking || (state === 'asking' && !check.error && (offer !== null || !sources.answered)));
  // One that failed stays said, with its button, while the two are asked again.
  const notCounted =
    offers &&
    offer !== null &&
    !unsaved &&
    !counted &&
    !check.checking &&
    (state === 'fresh' || (state === 'asking' && check.error !== null));

  const notSent = run.error instanceof RunNotSent ? run.error : null;
  const typed = offers && read?.origin === 'typed' ? read.protocol_text : null;
  // Until the strategy was read nobody knows that there is none.
  const nothingToRun =
    offers && sources.answered && read?.origin !== 'typed' && offer === null && !unsaved &&
    reading.page !== undefined;

  const statusId = `${id}-status`;
  const alertId = `${id}-alert`;
  const unsavedId = `${id}-unsaved`;
  const waitId = `${id}-wait`;
  /** Why Run is off, by the id of the words that say it; `null`: it is on. */
  const off = unread
    ? unread.id
    : unsaved
      ? unsavedId
      : over
        ? refused
          ? alertId
          : statusId
        : !counted
          ? statusId
          : state === 'asking' || pasteBusy
            ? waitId
            : null;
  // The box that is open runs the queries of PubMed; a run already sent is still shown here.
  const inBox = panel === 'paste' && !run.isBusy;
  const hasRun =
    offers && !inBox && (run.isBusy || (offer !== null && (counted !== undefined || (offer.from === 'working' && !notCounted))));

  const root = useRef<HTMLDivElement>(null);
  const lostFocus = useRef(false);
  const onGone = () => {
    lostFocus.current = true;
  };
  // The row takes the focus of a button that went, once what replaces it is there.
  useLayoutEffect(() => {
    if (!lostFocus.current) return;
    lostFocus.current = false;
    const row = root.current?.closest('li') ?? null;
    const newest = waiting ? null : row?.querySelector<HTMLElement>('[data-search-id]');
    (newest ?? focusableUntilBlur(row))?.focus();
  });

  const primary = panel === null ? 'default' : 'outline';
  // Run says the number itself: beside it the status is for who hears the page.
  const onRunItself = hasRun && !over && !run.isBusy;
  const line = cn('flex gap-y-2', isNarrow ? 'flex-col' : 'flex-wrap items-baseline gap-x-3');
  // Where the words would have less than this the buttons go under them.
  const said = cn('min-w-0 max-w-[36em]', !isNarrow && 'grow basis-40', '[&>:not(:empty)+:not(:empty)]:mt-1');
  const buttons = cn(
    'flex flex-wrap items-center gap-2 empty:hidden [@media(pointer:coarse)]:gap-y-3',
    !isNarrow && 'ml-auto justify-end',
  );

  return (
    <div
      ref={root}
      className={cn('min-w-0 [&>:not(:empty)]:mt-1', !isNarrow && (waiting ? ['flex-1', STATE_AFTER_NAME] : STATE_COLUMN))}
    >
      <div className={line}>
        <div className={said}>
          {waiting && waitingState}
          {/* There from the start: a status that arrives with its words is not read out. */}
          <div role="status" id={statusId} className="text-muted-foreground">
            {notSent && !notSent.unread && <p className="text-foreground">{searchErrorMessage(notSent)}</p>}
            {unread && saysUnread && (
              <p id={unread.id} className="text-foreground">
                {unread.text}
              </p>
            )}
            {checking && !unread && <p>{t('search', 'checking')}</p>}
            {offers && counted && !refused && (
              <p
                className={cn(
                  'tabular-nums',
                  over && 'text-foreground',
                  onRunItself && offer?.from === 'protocol' && 'sr-only',
                )}
              >
                {over
                  ? tooLargeMessage(counted.count, counted.limit, offer?.from)
                  : offer?.from === 'working'
                    ? fill(t('search', 'workingCount'), {records: recordsText(counted.count, false)})
                    : recordsText(counted.count, false)}
              </p>
            )}
            {notCounted && check.error && <p className="text-foreground">{checkFailureMessage(check.error)}</p>}
          </div>
          {run.error && !notSent && (
            <p role="alert" id={alertId} className="wrap-anywhere text-destructive">
              {plannedRunMessage(run.error, run.variables?.from)}
            </p>
          )}
          {offers && offer?.from === 'working' && (
            <p className="text-muted-foreground">{notInProtocolYet(canSave)}</p>
          )}
          {unsaved && <p id={unsavedId}>{t('search', 'workingUnsaved')}</p>}
        </div>
        <div className={buttons}>
          {hasRun && !run.isBusy && off === waitId && (
            <p id={waitId} className="text-muted-foreground">
              {t('search', state === 'asking' ? 'checking' : 'running')}
            </p>
          )}
          {hasRun && (
            <MayGo onGone={onGone}>
              <Button
                variant={over ? 'outline' : primary}
                size="sm"
                // Never `disabled`: it would drop the focus it holds.
                aria-disabled={off !== null || run.isBusy}
                aria-describedby={off && !run.isBusy ? `${nameId} ${off}` : nameId}
                onClick={() => {
                  if (off === null && !run.isBusy && offer) onRun(offer);
                }}
              >
                {run.isBusy || counted ? runLabel(counted?.count ?? 0, run.isBusy) : t('search', 'runWorking')}
              </Button>
            </MayGo>
          )}
          {offers && offer && over && (
            <MayGo onGone={onGone}>
              <Button
                variant={primary}
                size="sm"
                aria-describedby={nameId}
                onClick={() => onOpenBox(offer.query, 'splitAndRun')}
              >
                {t('search', 'splitAndRun')}
              </Button>
            </MayGo>
          )}
          {unsaved && (
            <Button variant="outline" size="sm" aria-describedby={nameId} onClick={onSearch}>
              {t('protocolSearch', 'openSearch')}
            </Button>
          )}
          {nothingToRun && (
            <Button variant="outline" size="sm" aria-describedby={nameId} onClick={onSearch}>
              {t('strategy', 'build')}
            </Button>
          )}
          {unread && saysUnread && (
            <MayGo onGone={onGone}>
              <Button variant="outline" size="sm" aria-describedby={nameId} onClick={unread.onRetry}>
                {t('search', 'retry')}
              </Button>
            </MayGo>
          )}
          {notCounted && (
            <MayGo onGone={onGone}>
              <Button variant="outline" size="sm" aria-describedby={nameId} onClick={check.checkAgain}>
                {t('strategy', 'checkAgain')}
              </Button>
            </MayGo>
          )}
        </div>
      </div>
      {offers && offer && !inBox && (
        <p className="max-w-[36em] text-muted-foreground">{t('search', 'sentToPubmed')}</p>
      )}
      {typed !== null && (
        <div className={line}>
          <p className={said}>{t('search', 'typedByHand')}</p>
          <Button
            variant="outline"
            size="sm"
            className={cn(isNarrow ? 'self-start' : 'ml-auto')}
            aria-describedby={nameId}
            onClick={() => onOpenBox(typed, 'pasteOpen')}
          >
            {t('search', 'checkTyped')}
          </Button>
        </div>
      )}
    </div>
  );
}
