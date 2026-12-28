/**
 * Reporting > Search report: what was searched, where, when and how, for the paper's supplement. It
 * draws what `buildSearchReport` says and decides nothing. Every source and every part after them is a
 * closed row; the copy has it all. Nothing is edited here: the links go where a fact is corrected.
 */
import {ChevronRight} from 'lucide-react';
import {useId, useState, type ReactNode} from 'react';
import {Link} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {LINE_LINK, QUIET_LINK} from '@/components/protocol/draftCopy';
import {CopyReportMenu} from '@/components/reporting/CopyReportMenu';
import {DISCLOSURE_TRIGGER} from '@/components/search/disclosure';
import {StateIcon} from '@/components/search/SourceState';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {Skeleton} from '@/components/ui/skeleton';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useSearchReport} from '@/hooks/reporting/useSearchReport';
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {FOCUS_SOURCES, searchViewLink, sourcesLink} from '@/lib/protocol/view';
import {generatedLine} from '@/lib/reporting/reportText';
import {buildSearchReport, type ReportItem, type SearchReport} from '@/lib/reporting/searchReport';
import {cn} from '@/lib/utils';

type Entry = Extract<ReportItem, {kind: 'entry'}>;

const isEntry = (item: ReportItem): item is Entry => item.kind === 'entry';

const needsAttention = (items: ReportItem[]): boolean =>
  items.some((item) => (isEntry(item) ? needsAttention(item.items) : item.kind === 'line' && item.attention === true));

/** Two entries can have one title, as two searches of one day: the later ones are numbered. */
function keyed(entries: Entry[]): [key: string, entry: Entry][] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const n = seen.get(entry.title) ?? 0;
    seen.set(entry.title, n + 1);
    return [`${n}:${entry.title}`, entry];
  });
}

interface RowProps {
  heading: 'h3' | 'h4' | 'h5';
  title: string;
  summary: string;
  attention: boolean;
  /** Told by the list of sources, which shows its note while one is open. */
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/** One closed row: its name, its summary and, when something inside needs it, the attention sign. */
function Row({heading: Heading, title, summary, attention, onOpenChange, children}: RowProps) {
  return (
    <Collapsible onOpenChange={onOpenChange}>
      <Heading>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className={cn(
              DISCLOSURE_TRIGGER,
              'flex w-[calc(100%+0.5rem)] items-start gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] font-normal hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center',
            )}
          >
            <ChevronRight
              className="mt-0.5 size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-1 flex-wrap gap-x-3">
              <span className="min-w-0 font-medium text-foreground wrap-anywhere">{title}</span>{' '}
              <span className="min-w-0 wrap-anywhere">{summary}</span>
              {attention && (
                <>
                  {' '}
                  <span className="inline-flex">
                    <StateIcon tone="attention" />
                    <span className="sr-only">{t('searchReport', 'unfinished')}</span>
                  </span>
                </>
              )}
            </span>
          </button>
        </CollapsibleTrigger>
      </Heading>
      <CollapsibleContent className="space-y-1 pb-3 pl-[1.375rem] pt-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A line or a query. A person's text is always a text node. */
function Fact({item}: {item: Exclude<ReportItem, Entry>}) {
  if (item.kind === 'query') {
    return (
      <div className="py-1">
        <p className="text-muted-foreground">{item.label}</p>
        <p className="select-text whitespace-pre-wrap wrap-anywhere rounded-md border border-border/50 p-2">{item.text}</p>
      </div>
    );
  }
  if (!item.attention) return <p className="whitespace-pre-line wrap-anywhere">{item.text}</p>;
  return (
    <p className="flex items-start gap-1.5">
      <StateIcon tone="attention" />
      <span className="min-w-0 wrap-anywhere">{item.text}</span>
    </p>
  );
}

function Facts({items}: {items: ReportItem[]}) {
  // The facts of one place never change their order, so the place is the key.
  return items.map((item, index) => (isEntry(item) ? null : <Fact key={index} item={item} />));
}

function SourceRow({source, onOpenChange}: {source: Entry; onOpenChange: (open: boolean) => void}) {
  const searches = source.items.filter(isEntry);
  return (
    <Row
      heading="h4"
      title={source.title}
      summary={source.summary}
      attention={needsAttention(source.items)}
      onOpenChange={onOpenChange}
    >
      <Facts items={source.items} />
      {/* One search is shown at once: the line above has its date. */}
      {searches.length === 1 ? (
        <Facts items={searches[0].items} />
      ) : (
        keyed(searches).map(([key, search]) => (
          <Row key={key} heading="h5" title={search.title} summary={search.summary} attention={needsAttention(search.items)}>
            <Facts items={search.items} />
          </Row>
        ))
      )}
    </Row>
  );
}

function Sources({title, items, note}: {title: string; items: ReportItem[]; note: string}) {
  const [open, setOpen] = useState<readonly string[]>([]);
  const sources = keyed(items.filter(isEntry));
  const toggle = (key: string, isOpen: boolean) =>
    setOpen((keys) => (isOpen ? [...keys, key] : keys.filter((one) => one !== key)));
  return (
    <div className="space-y-1">
      <h3 className={SECTION_HEADING}>{title}</h3>
      {sources.map(([key, source]) => (
        <SourceRow key={key} source={source} onOpenChange={(isOpen) => toggle(key, isOpen)} />
      ))}
      <Facts items={items} />
      {sources.some(([key]) => open.includes(key)) && <p className="text-muted-foreground">{note}</p>}
    </div>
  );
}

const PLACES = {
  sources: {copy: 'openSources', link: sourcesLink, state: FOCUS_SOURCES},
  search: {copy: 'openSearch', link: searchViewLink, state: undefined},
} as const;

/** With `describedBy` it stands in a line of text, and starts where the line does once it wraps. */
function PlaceLink({projectId, to, describedBy}: {projectId: string; to: keyof typeof PLACES; describedBy?: string}) {
  const {copy, link, state} = PLACES[to];
  return (
    <Button asChild variant="link" size="xs" className={cn(describedBy ? LINE_LINK : QUIET_LINK, 'shrink-0')}>
      <Link to={link(projectId)} state={state} aria-describedby={describedBy}>
        {t('searchReport', copy)}
      </Link>
    </Button>
  );
}

function Gaps({projectId, gaps}: {projectId: string; gaps: SearchReport['gaps']}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <h3 className={SECTION_HEADING}>{t('searchReport', 'gaps')}</h3>
      <ul className="space-y-1 [@media(pointer:coarse)]:space-y-3">
        {gaps.map(({text, to}, index) => (
          <li key={text} className="flex flex-wrap items-center gap-x-2">
            <span id={`${id}-${index}`} className="min-w-0 wrap-anywhere">
              {text}
            </span>
            <PlaceLink projectId={projectId} to={to} describedBy={`${id}-${index}`} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SearchReportView({projectId}: {projectId: string}) {
  const {data, isError, isFetching, isFetchedAfterMount, dataUpdatedAt, refetch} = useSearchReport(projectId);
  const headingId = useId();

  if (isError) return <ErrorState message={t('searchReport', 'loadError')} onRetry={() => void refetch()} />;
  // An answer kept from an earlier visit could be out of date: it is neither shown nor copied.
  if (!data || !isFetchedAfterMount) {
    return (
      <section role="status" aria-busy="true" aria-label={t('searchReport', 'loading')} className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-40 w-full" />
      </section>
    );
  }
  if (data.searches.length === 0 && data.identified_total === 0) {
    return (
      <section className="flex flex-col items-center gap-2 px-4 py-12 text-center">
        <h2 className={SECTION_HEADING}>{t('search', 'emptyTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">{t('search', 'emptyBody')}</p>
        <PlaceLink projectId={projectId} to="sources" />
      </section>
    );
  }

  const report = buildSearchReport(data);
  const head = {title: data.title, date: formatLocalDate(new Date(dataUpdatedAt).toISOString())};
  return (
    <section
      aria-labelledby={headingId}
      className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 text-[13px] text-foreground"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className={SECTION_HEADING}>
            {t('reporting', 'tabSearch')}
          </h2>
          <p className="wrap-anywhere">{head.title}</p>
          <p className="text-muted-foreground">{generatedLine(head.date)}</p>
        </div>
        <CopyReportMenu head={head} report={report} reading={isFetching} />
      </div>
      <Gaps projectId={projectId} gaps={report.gaps} />
      {report.sections.map(({id, title, items}) =>
        id === 'sources' ? <Sources key={id} title={title} items={items} note={report.note} /> : null,
      )}
      <div className="space-y-1">
        {report.sections.map(({id, title, summary, items}) =>
          id === 'sources' ? null : (
            <Row key={id} heading="h3" title={title} summary={summary} attention={needsAttention(items)}>
              <Facts items={items} />
            </Row>
          ),
        )}
      </div>
    </section>
  );
}
