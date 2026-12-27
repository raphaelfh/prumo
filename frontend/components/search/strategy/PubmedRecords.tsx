/** Ten records of the saved query, to judge the strategy by. Nothing here is imported or kept. */
import {useId, useRef, useState} from 'react';

import {ArticleViewButton} from '@/components/articles/ArticleViewButton';
import {QUIET_LINK} from '@/components/protocol/draftCopy';
import {RecordTerms} from '@/components/screening/RecordMeta';
import {StructuredAbstract} from '@/components/screening/StructuredAbstract';
import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import {SECTION_HEADING} from '@/components/ui/typography';
import {usePubmedRecords} from '@/hooks/search/usePubmedRecords';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {doiUrl} from '@/lib/doi';
import {fill} from '@/lib/reporting/fill';
import {pubmedUrl} from '@/lib/screening/recordMeta';
import {isAnswerLost, isRouteMissing, searchErrorMessage} from '@/lib/search/searchErrors';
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
}

function failureMessage(error: Error): string {
  if (isRouteMissing(error)) return t('search', 'errUnavailable');
  const unanswered = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return unanswered ? t('strategy', 'recordsFailed') : searchErrorMessage(error);
}

function rangeText(page: number, count: number): string {
  const shown = (n: number) => n.toLocaleString('en-US');
  return fill(t('strategy', 'recordsRange'), {
    from: shown(page * 10 + 1),
    to: shown(Math.min(page * 10 + 10, count)),
    total: shown(count),
  });
}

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

function RecordRow({record}: {record: PubmedRecordsRead['records'][number]}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const source = [record.journal, record.year].filter(Boolean).join(' · ');
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
        className="block w-full rounded-sm py-1.5 text-left break-words hover:bg-muted/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
      >
        <span className="block text-sm font-medium text-foreground">{record.title}</span>{' '}
        {source && <span className="block text-muted-foreground">{source}</span>}
      </button>
      <div id={detailsId} hidden={!open} className="space-y-2 pb-3 pt-1 break-words">
        {open && (
          <>
            {record.abstract ? (
              <StructuredAbstract abstract={record.abstract} />
            ) : (
              <p className="text-muted-foreground">{t('screening', 'noAbstract')}</p>
            )}
            <RecordTerms article={{mesh_terms: record.mesh, keywords: null}} />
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

export function PubmedRecords({projectId, check, queryText, outdated, outdatedId, visible}: PubmedRecordsProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const earlierId = `${id}-earlier`;
  const section = useRef<HTMLElement>(null);
  const count = check.result?.count ?? 0;
  const records = usePubmedRecords(projectId, !outdated && count > 0 ? queryText : null, visible);
  const list = count > 0 ? records.shown : null;
  // Of another query than the one now saved and counted.
  const earlier = list !== null && (outdated || list.askedText !== queryText);
  const dimmed = earlier || records.loading || records.failed !== null;
  const off = outdated || earlier;
  // Why the buttons are off: the sentence over the list, else the one beside the total.
  const offReason = earlier ? earlierId : outdated ? outdatedId : undefined;

  const show = (order: RecordsOrder) => {
    if (!off) records.show(order);
  };
  const nothingFound = check.result !== undefined && count === 0 && !outdated;
  const line = records.loading
    ? t('strategy', 'checkingPubmed')
    : records.failed
      ? failureMessage(records.failed)
      : // PubMed may have fewer records now than when they were counted.
        nothingFound || list?.read.count === 0
        ? t('strategy', 'recordsNone')
        : list && rangeText(list.page, list.read.count);

  return (
    <section ref={section} aria-labelledby={check.result && titleId} className="space-y-2">
      {check.result && (
        <h3 id={titleId} className={SECTION_HEADING}>
          {t('strategy', 'records')}
        </h3>
      )}
      {count > 0 && (
        <div role="group" aria-label={t('strategy', 'recordsOrder')} className="flex flex-wrap gap-1">
          <ArticleViewButton
            active={records.order === 'best'}
            disabled={off}
            describedById={offReason}
            label={t('strategy', 'bestMatch')}
            onClick={() => show('best')}
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2">
        {/* Always here, and empty until there is something to say: a reader hears only what changes in it. */}
        <div role="status" className="min-w-0 text-foreground">
          {earlier && (
            <p id={earlierId} className="font-medium">
              {t('strategy', 'resultOutdated')}
            </p>
          )}
          {line && <p className="tabular-nums">{line}</p>}
          {list !== null && list.read.not_shown > 0 && (
            <p>{fill(t('strategy', 'recordsNotShown'), {n: list.read.not_shown})}</p>
          )}
        </div>
        {records.failed && (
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
      {list !== null && list.read.records.length > 0 && (
        <ul
          // Another ten start closed.
          key={`${list.order}:${list.page}:${list.askedText}`}
          role="list"
          className={cn('divide-y divide-border/40', dimmed && 'opacity-60')}
        >
          {list.read.records.map((record) => (
            <RecordRow key={record.pmid} record={record} />
          ))}
        </ul>
      )}
    </section>
  );
}
