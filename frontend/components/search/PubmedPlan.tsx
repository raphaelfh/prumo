/** In PubMed's row: the query on offer, its count and its run, and what the last press of that run said. */
import {useId, useLayoutEffect, useRef, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {useViewActive} from '@/contexts/ViewActiveContext';
import type {FreshSources} from '@/hooks/search/useFreshSources';
import type {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useSourceCheck} from '@/hooks/search/useSourceCheck';
import type {StrategyReading} from '@/hooks/search/useStrategyRead';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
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
import {cn} from '@/lib/utils';

export interface PubmedPlanSource extends Pick<FreshSources, 'sources' | 'state' | 'ask'> {
  projectId: string;
  /** The strategy in Search; it is only read here. */
  reading: StrategyReading;
  offer: QueryOnOffer | null;
  /** Held by the section: what a press said outlives the offer it was made on. */
  run: Pick<ReturnType<typeof useRunPubmedQuery>, 'isBusy' | 'error' | 'variables'>;
  /** A pasted query is running. */
  pasteBusy: boolean;
  /** A panel is open: the one filled button is its own. */
  panelOpen: boolean;
  onRun: (offer: QueryOnOffer) => void;
  /** Opens the Search view. */
  onSearch: () => void;
  /** Puts a text in the paste box, unchecked, with a line on why it is there. */
  onOpenBox: (text: string, note: string | null) => void;
}

interface PubmedPlanProps extends PubmedPlanSource {
  /** PubMed has no live run. */
  waiting: boolean;
  canReview: boolean;
  /** The id of the source's name. */
  nameId: string;
}

/** A button that goes away with the focus in it: `onGone` is told. */
function MayGo({onGone, children}: {onGone: () => void; children: ReactNode}) {
  const box = useRef<HTMLSpanElement>(null);
  const gone = useRef(onGone);
  useLayoutEffect(() => {
    gone.current = onGone;
  });
  useLayoutEffect(() => {
    const node = box.current;
    // Runs while the button is still in the page.
    return () => {
      if (node?.contains(document.activeElement)) gone.current();
    };
  }, []);
  return <span ref={box}>{children}</span>;
}

export function PubmedPlan(props: PubmedPlanProps) {
  const {projectId, sources, state, ask, reading, offer, run, pasteBusy, panelOpen, onRun, onSearch, onOpenBox} = props;
  const {waiting, canReview, nameId} = props;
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
  const unread = state === 'failed' && (offers || notSent?.reason === 'unread');
  const typed = offers && read?.origin === 'typed' ? read.protocol_text : null;
  // Until the strategy was read nobody knows that there is none.
  const nothingToRun =
    offers && sources.answered && read?.origin !== 'typed' && offer === null && !unsaved &&
    (reading.page !== undefined || reading.loadError !== null);

  const statusId = `${id}-status`;
  const alertId = `${id}-alert`;
  const unsavedId = `${id}-unsaved`;
  const waitId = `${id}-wait`;
  /** Why Run is off, by the id of the words that say it; `null`: it is on. */
  const off = unread
    ? statusId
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
  const hasRun =
    offers && (run.isBusy || (offer !== null && (counted !== undefined || (offer.from === 'working' && !notCounted))));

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

  return (
    <div ref={root} className={cn('max-w-[36em] [&>:not(:empty)]:mt-1', !isNarrow && 'ml-43')}>
      {/* There from the start: a status that arrives with its words is not read out. */}
      <div role="status" id={statusId} className="text-muted-foreground">
        {notSent && notSent.reason !== 'unread' && <p className="text-foreground">{searchErrorMessage(notSent)}</p>}
        {unread && <p className="text-foreground">{t('search', 'sourcesUnread')}</p>}
        {checking && !unread && <p>{t('search', 'checking')}</p>}
        {offers && counted && !refused && (
          <p className={cn('tabular-nums', over && 'text-foreground')}>
            {over ? tooLargeMessage(counted.count, counted.limit) : recordsText(counted.count, false)}
          </p>
        )}
        {notCounted && check.error && <p className="text-foreground">{checkFailureMessage(check.error)}</p>}
      </div>
      {run.error && !notSent && (
        <p role="alert" id={alertId} className="wrap-anywhere text-destructive">
          {plannedRunMessage(run.error)}
        </p>
      )}
      {typed !== null && <p>{t('search', 'typedByHand')}</p>}
      {offers && offer?.from === 'working' && <p className="text-muted-foreground">{t('search', 'workingNotSaved')}</p>}
      {unsaved && <p id={unsavedId}>{t('search', 'workingUnsaved')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {hasRun && (
          <MayGo onGone={onGone}>
            <Button
              variant={panelOpen ? 'outline' : 'default'}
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
        {hasRun && !run.isBusy && off === waitId && (
          <p id={waitId} className="text-muted-foreground">
            {t('search', state === 'asking' ? 'checking' : 'running')}
          </p>
        )}
        {offers && offer && over && (
          <MayGo onGone={onGone}>
            <Button
              variant="outline"
              size="sm"
              aria-describedby={nameId}
              onClick={() => onOpenBox(offer.query, t('search', 'tooManySplit'))}
            >
              {t('search', 'splitAndRun')}
            </Button>
          </MayGo>
        )}
        {typed !== null && (
          <Button variant="outline" size="sm" aria-describedby={nameId} onClick={() => onOpenBox(typed, null)}>
            {t('search', 'checkTyped')}
          </Button>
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
        {unread && (
          <MayGo onGone={onGone}>
            <Button variant="outline" size="sm" aria-describedby={nameId} onClick={ask}>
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
      {offers && offer && <p className="text-muted-foreground">{t('search', 'sentToPubmed')}</p>}
    </div>
  );
}
