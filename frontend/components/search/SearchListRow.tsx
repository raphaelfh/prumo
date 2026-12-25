/** One search: its source, date, count and status, with what was run behind a disclosure. */
import {ChevronRight} from 'lucide-react';
import type {ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {lastSearched, rowStatus} from '@/lib/search/rowStatus';
import {localToday, searchSourceLabel} from '@/lib/search/sources';
import {cn} from '@/lib/utils';
import type {SearchRow} from '@/services/searchService';

const Detail = ({label, children}: {label: string; children: ReactNode}) => (
  <div>
    <p className="text-muted-foreground">{label}</p>
    {children}
  </div>
);

const Text = ({children}: {children: string}) => (
  <p className="max-h-64 max-w-[36em] overflow-y-auto whitespace-pre-wrap break-words">{children}</p>
);

function Details({row}: {row: SearchRow}) {
  return (
    <div className="space-y-2 pb-1 pt-1">
      {row.query_text ? (
        <Detail label={t('search', 'asRun')}>
          <Text>{row.query_text}</Text>
        </Detail>
      ) : (
        <p className="text-muted-foreground">{t('search', 'noQuery')}</p>
      )}
      {row.reading && (
        <Detail label={t('search', 'readAs')}>
          <Text>{row.reading}</Text>
        </Detail>
      )}
      {row.skipped.length > 0 && (
        <Detail label={t('search', 'skipped')}>
          <ul className="max-w-[36em] break-words">
            {row.skipped.map((phrase, index) => (
              <li key={index}>{phrase}</li>
            ))}
          </ul>
        </Detail>
      )}
      {row.not_found.length > 0 && (
        <Detail label={fill(t('search', 'statusNotReturned'), {n: row.not_found_count.toLocaleString('en-US')})}>
          <Text>{row.not_found.join(', ')}</Text>
        </Detail>
      )}
    </div>
  );
}

export function SearchListRow({row, isLatest}: {row: SearchRow; isLatest: boolean}) {
  const isNarrow = useIsNarrow();
  const {text, notes} = rowStatus(row);
  const withdrawn = row.withdrawn_at !== null;
  const name = searchSourceLabel(row.source, row.source_label);
  const date = formatCalendarDate(row.searched_on);
  const Identity = withdrawn ? 's' : 'div';

  return (
    <li data-search-id={row.id} className={cn(isNarrow ? 'rounded-lg border border-border/40 p-3' : 'py-2')}>
      <div className={cn('flex gap-x-3 gap-y-0.5', isNarrow ? 'flex-col' : 'items-baseline')}>
        <Identity className={cn('flex min-w-0 shrink-0 gap-x-3', withdrawn && 'text-muted-foreground')}>
          <span className={cn('truncate font-medium', !isNarrow && 'w-40')}>{name}</span>
          <span className={cn('shrink-0 text-muted-foreground', !isNarrow && 'w-24')}>{date}</span>
        </Identity>
        <span className={cn('shrink-0 tabular-nums text-muted-foreground', !isNarrow && 'w-24')}>
          {row.reported_count ? fill(t('search', 'foundCount'), {n: row.reported_count.toLocaleString('en-US')}) : null}
        </span>
        <div className="min-w-0 max-w-[36em] break-words">
          <p className={cn(withdrawn && 'text-muted-foreground')}>{text}</p>
          {notes.map((note, index) => (
            // Two files of one name make the same line, so the place is the key.
            <p key={index} className="text-muted-foreground">
              {note}
            </p>
          ))}
          {isLatest && <p className="text-muted-foreground">{lastSearched(row.searched_on, localToday())}</p>}
        </div>
      </div>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" className="group -ml-2 mt-0.5 text-muted-foreground">
            <ChevronRight
              className="transition-transform group-data-[state=open]:rotate-90"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            {t('search', 'showQuery')}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Details row={row} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}
