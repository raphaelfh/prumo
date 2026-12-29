/** Ten records of the saved query, to judge the strategy by. Nothing here is imported or kept. */
import {ChevronRight} from 'lucide-react';
import {useId, useLayoutEffect, useRef, useState} from 'react';

import {ArticleViewButton} from '@/components/articles/ArticleViewButton';
import {QUIET_LINK} from '@/components/protocol/draftCopy';
import {FieldHint} from '@/components/patterns/FieldHint';
import {StructuredAbstract} from '@/components/screening/StructuredAbstract';
import {BLOCK} from '@/components/search/strategy/block';
import {ConceptKey} from '@/components/search/strategy/ConceptKey';
import {MarkedText} from '@/components/search/strategy/MarkedText';
import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import {SECTION_HEADING} from '@/components/ui/typography';
import {LAST_PAGE, usePubmedRecords} from '@/hooks/search/usePubmedRecords';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {doiUrl} from '@/lib/doi';
import {fill} from '@/lib/reporting/fill';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {parseStructuredAbstract} from '@/lib/screening/abstract';
import {pubmedUrl} from '@/lib/screening/recordMeta';
import type {ConceptSign} from '@/lib/search/conceptSigns';
import type {Piece} from '@/lib/search/conceptWords';
import {EARLIER} from '@/lib/search/earlier';
import {isPubmedUnanswered, isRandomTooLarge, isRouteMissing, searchErrorMessage} from '@/lib/search/searchErrors';
import {cn} from '@/lib/utils';
import type {PubmedRecordsRead, RecordsOrder} from '@/services/searchService';

interface PubmedRecordsProps {
  projectId: string;
  check: StrategyCheck;
  /** The saved query. */
  queryText: string | null;
  /** An edit is not saved, or the saved query has no checked count. */
  outdated: boolean;
  /** Id of the sentence that says so beside the total. */
  outdatedId: string;
  visible: boolean;
  /** Finds the words of the saved strategy's concepts. */
  find: (text: string) => Piece[];
  /** Of the concepts of the saved strategy. */
  signs: ConceptSign[];
  /** Those of them that have a term: the key. */
  keySigns: ConceptSign[];
}

function failureMessage(error: Error): string {
  if (isRouteMissing(error)) return t('search', 'errUnavailable');
  return isPubmedUnanswered(error) ? t('strategy', 'recordsFailed') : searchErrorMessage(error);
}

const shownNumber = (n: number) => n.toLocaleString('en-US');

/** `null` past the end: PubMed may have fewer records now than when the page before was read. */
function rangeText(order: RecordsOrder, page: number, count: number): string | null {
  if (page * 10 >= count) return null;
  return fill(t('strategy', order === 'random' ? 'randomRange' : 'recordsRange'), {
    from: shownNumber(page * 10 + 1),
    to: shownNumber(Math.min(page * 10 + 10, count)),
    total: shownNumber(count),
  });
}

/** Why no ten follow these. */
function endText(page: number, count: number): string | null {
  if ((page + 1) * 10 >= count) return t('strategy', 'recordsEnd');
  return page >= LAST_PAGE ? t('strategy', 'recordsLastPage') : null;
}

const ORDERS = [
  {order: 'best', label: 'bestMatch'},
  {order: 'random', label: 'random10'},
] as const;

const LINK = cn(
  QUIET_LINK,
  'relative inline-block max-w-full break-words rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
  COARSE_HIT,
);

function OutLink({href, children}: {href: string | null; children: string}) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

/** Its texts without the labels, which have no marks. */
function textsOf(abstract: string | null): string[] {
  if (!abstract) return [];
  return parseStructuredAbstract(abstract)?.map(({text}) => text) ?? [abstract];
}

interface RecordRowProps extends Pick<PubmedRecordsProps, 'find' | 'signs'> {
  record: PubmedRecordsRead['records'][number];
}

function RecordRow({record, find, signs}: RecordRowProps) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const row = useRef<HTMLLIElement>(null);
  // What opened may be under the fold: a press would seem to do nothing.
  useLayoutEffect(() => {
    if (open && row.current) scrollIntoPane(row.current, 'nearest');
  }, [open]);
  const marked = new Set([record.title, ...textsOf(record.abstract)].flatMap(find).map(({conceptId}) => conceptId));
  const concepts = signs.filter(({id}) => marked.has(id)).map(({number, name}) => `${number} ${name}`);
  const source = [record.journal, record.year].filter(Boolean).join(' · ');
  return (
    <li ref={row}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
        className="group block w-full rounded-sm px-1 py-1.5 text-left break-words hover:bg-muted/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
      >
        <span className="flex items-start gap-1">
          {/* As tall as a line of the title, so that it stands at the middle of the first one. */}
          <ChevronRight
            className="h-5 w-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              <MarkedText text={record.title} find={find} signs={signs} />
            </span>{' '}
            {source && <span className="block text-muted-foreground">{source}</span>}
          </span>
        </span>
      </button>
      {/* In line with the title. */}
      <div id={detailsId} hidden={!open} className="relative space-y-2 pr-1 pb-3 pl-5.5 pt-1 break-words">
        {open && (
          <>
            {/* The marks are drawn only: this says them once, and is not copied with the abstract. */}
            {concepts.length > 0 && (
              <p className="sr-only select-none">
                {fill(t('strategy', 'conceptsMarked'), {concepts: concepts.join(', ')})}
              </p>
            )}
            {record.abstract ? (
              <StructuredAbstract
                abstract={record.abstract}
                labelLevel="h4"
                renderText={(text, earlier) => <MarkedText text={text} earlier={earlier} find={find} signs={signs} />}
              />
            ) : (
              <p className="text-muted-foreground">{t('screening', 'noAbstract')}</p>
            )}
            {record.mesh.length > 0 && (
              <p className="text-[13px] text-muted-foreground">
                <span className="font-medium text-foreground">{t('screening', 'meshLabel')}</span> {record.mesh.join(' · ')}
              </p>
            )}
            {/* Far enough apart that two touch targets never overlap. */}
            <div className="flex flex-wrap gap-x-4 gap-y-1 [@media(pointer:coarse)]:gap-y-6">
              <OutLink href={pubmedUrl(record.pmid)}>{t('strategy', 'openInPubmed')}</OutLink>
              <OutLink href={doiUrl(record.doi)}>{`${t('screening', 'doiLabel')} ${record.doi}`}</OutLink>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

export function PubmedRecords(props: PubmedRecordsProps) {
  const {projectId, check, queryText, outdated, outdatedId, visible, find, signs, keySigns} = props;
  const id = useId();
  const titleId = `${id}-title`;
  const earlierId = `${id}-earlier`;
  const lineId = `${id}-line`;
  const endId = `${id}-end`;
  const section = useRef<HTMLElement>(null);
  const bestMatch = useRef<HTMLButtonElement>(null);
  /** What in the section has the focus. */
  const focused = useRef<Element | null>(null);
  const count = check.result?.count ?? 0;
  const limit = check.result?.limit ?? 0;
  const randomClosed = count > limit;
  const records = usePubmedRecords(projectId, !outdated && count > 0 ? queryText : null, visible, randomClosed);
  const closed = records.order === 'random' && randomClosed;
  const refused = isRandomTooLarge(records.failed) ? records.failed.details : undefined;
  // No random ten of so many records: known from the check, or told by the server.
  const tooLarge = closed ? {count, limit} : refused;
  const list = count > 0 && !tooLarge ? records.shown : null;
  // Of another query than the one now saved and counted.
  const earlier = list !== null && (outdated || list.askedText !== queryText);
  const off = outdated || earlier;
  // Why the buttons are off: the sentence over the list, else the one beside the total.
  const offReason = earlier ? earlierId : outdated ? outdatedId : undefined;

  const waiting = records.loading || records.failed !== null;
  // Said under the range, so only while there is one to say it of.
  const end = list && list.read.count > 0 && !earlier && !waiting ? endText(list.page, list.read.count) : null;
  const anotherOff = off || waiting || end !== null;

  const show = (order: RecordsOrder) => {
    if (!off) records.show(order);
  };
  // Which list it is, said also while another is asked or has failed: the button then pressed is of that other.
  const range = list && rangeText(list.order, list.page, list.read.count);
  const listKey = list && `${list.order}:${list.page}:${list.askedText}`;
  const nothingFound = check.result !== undefined && count === 0 && !outdated;
  const line = tooLarge
    ? // The count of an earlier query says nothing of the one now saved.
      !outdated &&
      fill(t('strategy', 'randomTooLarge'), {
        limit: shownNumber(Number(tooLarge.limit)),
        count: shownNumber(Number(tooLarge.count)),
      })
    : records.loading
      ? t('strategy', 'checkingPubmed')
      : records.failed
        ? failureMessage(records.failed)
        : // PubMed may have fewer records now than when they were counted.
          (nothingFound || list?.read.count === 0) && t('strategy', 'recordsNone');

  // A new list, or none, takes away the rows and the buttons before it: the focus one held stays here.
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    const next = tooLarge ? bestMatch.current : null;
    (next ?? focusableUntilBlur(section.current))?.focus();
  });

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it hears the focus move inside it, and is no control
    <section
      ref={section}
      aria-labelledby={check.result && titleId}
      // Before the first answer it holds nothing to frame.
      className={cn(check.result && BLOCK, 'space-y-2')}
      onFocus={(event) => {
        focused.current = event.target;
      }}
      onBlur={(event) => {
        // Still the active element: only the window lost the focus, and gives it back.
        if (document.activeElement !== event.target) focused.current = null;
      }}
    >
      {check.result && (
        <div className="flex items-center gap-1">
          <h3 id={titleId} className={SECTION_HEADING}>
            {t('strategy', 'records')}
          </h3>
          <FieldHint label={t('strategy', 'records')} hint={t('strategy', 'recordsHint')} />
        </div>
      )}
      {count > 0 && (
        // On touch the rows stand apart, so that two targets never overlap once it wraps.
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 [@media(pointer:coarse)]:gap-y-2.5">
          <div role="group" aria-label={t('strategy', 'recordsOrder')} className="flex flex-wrap gap-1">
            {ORDERS.map(({order, label}) => (
              <ArticleViewButton
                key={order}
                ref={order === 'best' ? bestMatch : undefined}
                active={records.order === order}
                disabled={off}
                describedById={offReason}
                label={t('strategy', label)}
                onClick={() => show(order)}
              />
            ))}
          </div>
          {list !== null && list.read.count > 0 && (
            <Button
              variant="ghost"
              size="xs"
              // Never `disabled`: it would drop the focus it holds.
              aria-disabled={anotherOff}
              aria-describedby={offReason ?? (waiting ? lineId : end ? endId : undefined)}
              onClick={() => {
                if (!anotherOff) records.another();
              }}
            >
              {t('strategy', 'another10')}
            </Button>
          )}
        </div>
      )}
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-2',
          // On touch the target of Check again keeps clear of those of the order buttons.
          records.failed && '[@media(pointer:coarse)]:pt-1',
        )}
      >
        {/* Always here, and empty until there is something to say. Not atomic: a reader hears only what
            changes in it, and not the range again while another list is asked. */}
        <div role="status" aria-atomic="false" className="min-w-0 text-foreground">
          {earlier && (
            <p id={earlierId} className="font-medium">
              {t('strategy', 'resultOutdated')}
            </p>
          )}
          {(range || line) && (
            <div className="flex flex-wrap gap-x-3 tabular-nums">
              {range && (
                // A new list is news, also when its range is the same.
                <p key={listKey} className={cn(waiting && 'text-muted-foreground')}>
                  {range}
                </p>
              )}
              {line && <p id={lineId}>{line}</p>}
            </div>
          )}
          {end && <p id={endId}>{end}</p>}
          {list !== null && list.read.not_shown > 0 && (
            <p>{fill(t('strategy', 'recordsNotShown'), {n: list.read.not_shown})}</p>
          )}
        </div>
        {records.failed && !tooLarge && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              // This button goes as it is pressed: the section takes the focus first.
              focusableUntilBlur(section.current)?.focus();
              records.again();
            }}
          >
            {t('strategy', 'checkAgain')}
          </Button>
        )}
      </div>
      {list !== null && list.order === 'random' && list.read.records.length > 0 && (
        <p className="text-muted-foreground">{t('strategy', 'randomExpected')}</p>
      )}
      {list !== null && list.read.records.length > 0 && <ConceptKey signs={keySigns} />}
      {list !== null && list.read.records.length > 0 && (
        <ul
          // Another ten start closed.
          key={listKey}
          role="list"
          className={cn('divide-y divide-border/40', (earlier || waiting) && EARLIER)}
        >
          {list.read.records.map((record) => (
            <RecordRow key={record.pmid} record={record} find={find} signs={signs} />
          ))}
        </ul>
      )}
    </section>
  );
}
