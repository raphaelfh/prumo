/** One search: its source, date, count and status, with what was run behind a disclosure. */
import {ChevronRight, MoreHorizontal} from 'lucide-react';
import {useEffect, useId, type ReactNode} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {ChoiceMenu, type Choice} from '@/components/search/ChoiceMenu';
import {SourceName} from '@/components/search/SourceName';
import {SourceState} from '@/components/search/SourceState';
import {DATE_COLUMN, FOUND_COLUMN} from '@/components/search/columns';
import {DISCLOSURE_TRIGGER} from '@/components/search/disclosure';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {useIsNarrow} from '@/hooks/use-mobile';
import {useRetrySearchImport} from '@/hooks/search/usePubmedSearch';
import {t} from '@/lib/copy';
import {formatCalendarDate, formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {importUnderWay, lastSearched, notRead, notReturned, rowStatus} from '@/lib/search/rowStatus';
import {searchErrorMessage} from '@/lib/search/searchErrors';
import {localToday, searchSourceLabel, sourceRowName} from '@/lib/search/sources';
import {cn} from '@/lib/utils';
import type {SearchListRead, SearchRow} from '@/services/searchService';

const Detail = ({label, children}: {label: string; children: ReactNode}) => (
  <div>
    <p className="text-muted-foreground">{label}</p>
    {children}
  </div>
);

const Text = ({children}: {children: string}) => (
  <p className="max-w-[36em] whitespace-pre-wrap break-words">{children}</p>
);

/** What a run on the register was built from, and the data it read. */
function RegisterRun({run}: {run: NonNullable<SearchRow['register_run']>}) {
  return (
    <div className="max-w-[36em] break-words text-muted-foreground">
      <p>{fill(t('register', 'usedConcepts'), {names: run.concepts.join(', ')})}</p>
      {run.left_out.length > 0 && <p>{fill(t('register', 'notSent'), {words: run.left_out.join(', ')})}</p>}
      <p>
        {fill(t('register', 'dataOf'), {
          date: formatCalendarDate(run.data_timestamp.slice(0, 10)),
          version: run.api_version,
        })}
      </p>
    </div>
  );
}

/** The ids of records that did not come in; the server lists only the first of many. */
function MissingIds({label, ids, count}: {label: string; ids: string[]; count: number}) {
  return (
    <Detail label={label}>
      <Text>{ids.join(', ')}</Text>
      {count > ids.length && (
        <p className="text-muted-foreground">{fill(t('search', 'notReturnedFirst'), {n: ids.length})}</p>
      )}
    </Detail>
  );
}

function Details({row}: {row: SearchRow}) {
  const source = searchSourceLabel(row.source, row.source_label);
  return (
    <div className="space-y-2 pb-1 pt-1">
      {row.query_text ? (
        <Detail label={t('search', 'asRun')}>
          <Text>{row.query_text}</Text>
        </Detail>
      ) : (
        <p className="text-muted-foreground">{t('search', 'noQuery')}</p>
      )}
      {row.platform && (
        <Detail label={t('search', 'detailPlatform')}>
          <Text>{row.platform}</Text>
        </Detail>
      )}
      {row.limits_note && (
        <Detail label={t('search', 'detailLimits')}>
          <Text>{row.limits_note}</Text>
        </Detail>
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
      {row.register_run && <RegisterRun run={row.register_run} />}
      {row.not_found.length > 0 && (
        <MissingIds label={notReturned(source, row.not_found_count)} ids={row.not_found} count={row.not_found_count} />
      )}
      {row.unreadable_count > 0 && (
        <MissingIds label={notRead(source, row.unreadable_count)} ids={row.unreadable} count={row.unreadable_count} />
      )}
      {row.created_by_name && (
        <p className="text-muted-foreground">{fill(t('search', 'loggedBy'), {name: row.created_by_name})}</p>
      )}
      {row.corrected_at && (
        <p className="text-muted-foreground">
          {fill(t('search', 'correctedOn'), {date: formatLocalDate(row.corrected_at)})}
        </p>
      )}
    </div>
  );
}

/** What the list's rows need to offer their writes. */
export interface RowActions {
  projectId: string;
  /** Absent for who may not run a search, and where there is nothing to run. Offered on the newest live run. */
  onUpdate?: (row: SearchRow) => void;
  /** *Repeat the exact query*. Absent for who may not run a search. */
  onRunAgain?: (query: string) => void;
  /** Absent for who may not log a search. */
  onAddFile?: (row: SearchRow, opener: HTMLElement) => void;
  onLogAgain?: (row: SearchRow) => void;
  /** Offered on a row only when the server says this person may change it. */
  onCorrect: (row: SearchRow) => void;
  onWithdraw: (row: SearchRow) => void;
  /** The row's own answer to a retry replaces what the section said before. */
  onRetry: () => void;
}

/** *Try again* on a failed import, and what came of it. */
function Retry({
  row,
  describedBy,
  projectId,
  onRetry,
}: Pick<RowActions, 'projectId' | 'onRetry'> & {row: SearchRow; describedBy: string}) {
  const retry = useRetrySearchImport(projectId);
  const canRetry = row.import_run?.can_retry ?? false;
  // Once the list shows the import under way, the retry's "did not start" is over for good.
  const underWay = importUnderWay(row);
  const notStarted = retry.data?.import_status === 'failed';
  const {reset} = retry;
  useEffect(() => {
    if (notStarted && underWay) reset();
  }, [notStarted, underWay, reset]);
  return (
    <>
      {canRetry && (
        <Button
          variant="ghost"
          size="xs"
          aria-describedby={describedBy}
          disabled={retry.isPending}
          onClick={() => {
            onRetry();
            retry.mutate(row.id);
          }}
        >
          {t('search', 'retry')}
        </Button>
      )}
      {notStarted && !underWay && (
        <p role="status" className="basis-full text-muted-foreground">
          {t('search', 'savedNotStarted')}
        </p>
      )}
      {retry.error && (
        <p role="alert" className="basis-full text-destructive">
          {searchErrorMessage(retry.error)}
        </p>
      )}
    </>
  );
}

/** What can be done with a run, in the order of the menu. */
function rowChoices(row: SearchRow, isLatest: boolean, actions: RowActions): Choice[] {
  const {onUpdate, onRunAgain, onAddFile, onLogAgain, onCorrect, onWithdraw} = actions;
  const {query_text: query} = row;
  const live = row.withdrawn_at === null;
  const logged = row.query_origin !== 'run_here';
  // Zero results take no file: such a search is withdrawn and logged again.
  const takesFiles = logged && live && row.not_imported_reason === null && row.reported_count !== 0;
  const changes = row.can_change && live;
  const choices: Choice[] = [];
  const offer = (label: string, act: Choice['act']) => choices.push({label, act});
  if (onUpdate && isLatest && live) offer(t('search', 'updateSearch'), () => onUpdate(row));
  if (onRunAgain && row.source === 'pubmed' && query) offer(t('search', 'repeatExact'), () => onRunAgain(query));
  if (onAddFile && takesFiles) offer(t('search', 'addFile'), (trigger) => onAddFile(row, trigger));
  if (onLogAgain && logged) offer(t('search', 'logAgain'), () => onLogAgain(row));
  // A search run here keeps what was run: it can only be withdrawn.
  if (changes && logged) offer(t('search', 'correct'), () => onCorrect(row));
  if (changes) offer(t('search', 'withdraw'), () => onWithdraw(row));
  return choices;
}

interface RowMenuProps {
  row: SearchRow;
  isLatest: boolean;
  describedBy: string;
  actions: RowActions;
}

function RowMenu({row, isLatest, describedBy, actions}: RowMenuProps) {
  const choices = rowChoices(row, isLatest, actions);
  if (choices.length === 0) return null;
  return (
    <ChoiceMenu choices={choices}>
      <IconButton
        size="icon-xs"
        // Takes the focus back when a dialog of the row closes.
        data-row-menu
        aria-describedby={describedBy}
        label={t('search', 'rowMenu')}
        icon={<MoreHorizontal strokeWidth={1.5} aria-hidden="true" />}
      />
    </ChoiceMenu>
  );
}

interface SearchListRowProps {
  row: SearchRow;
  /** The id its name takes, for what stands beside it in the row of its source. */
  nameId?: string;
  isLatest: boolean;
  comparedWith: SearchListRead['compared_with'];
  actions: RowActions;
  /** What starts the next search of the source: beside the row, on a phone under it. */
  next?: ReactNode;
}

export function SearchListRow({row, nameId: givenId, isLatest, comparedWith, actions, next}: SearchListRowProps) {
  const ownId = useId();
  const nameId = givenId ?? `${ownId}-name`;
  const dateId = `${ownId}-date`;
  // Many rows have buttons of the same name: each is told apart by its search.
  const describedBy = `${nameId} ${dateId}`;
  const isNarrow = useIsNarrow();
  const {text, notes, tone} = rowStatus(row);
  const withdrawn = row.withdrawn_at !== null;
  const name = sourceRowName(row.source, row.source_label);
  const date = formatCalendarDate(row.searched_on);
  const searchedAgo = isLatest ? lastSearched(row.searched_on, localToday()) : null;
  const Identity = withdrawn ? 's' : 'div';

  return (
    <div
      data-search-id={row.id}
      // Takes the focus after its search is run.
      tabIndex={-1}
      className="focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div className="flex items-start gap-2">
        <div className={cn('flex min-w-0 flex-1 gap-x-3', isNarrow ? 'flex-col gap-y-1.5' : 'items-baseline')}>
          <Identity className={cn('flex min-w-0 shrink-0 gap-x-3', withdrawn && 'text-muted-foreground')}>
            <SourceName id={nameId} name={name} />
            <span id={dateId} className={cn('shrink-0 text-muted-foreground', !isNarrow && DATE_COLUMN)}>
              {date}
            </span>
          </Identity>
          <span className={cn('shrink-0 tabular-nums text-muted-foreground empty:hidden', !isNarrow && [FOUND_COLUMN, 'empty:block'])}>
            {row.reported_count ? fill(t('search', 'foundCount'), {n: row.reported_count.toLocaleString('en-US')}) : null}
          </span>
          <div className="min-w-0 max-w-[36em] space-y-1 break-words">
            <SourceState tone={tone}>{text}</SourceState>
            {notes.map((note, index) => (
              // Two files of one name make the same line, so the place is the key.
              <p key={index} className="text-muted-foreground">
                {note}
              </p>
            ))}
            {row.strategy === 'earlier' && (
              <p className="text-muted-foreground">
                {comparedWith === 'protocol' ? t('search', 'differsFromProtocol') : t('search', 'differsFromWorking')}
              </p>
            )}
            {searchedAgo && <p className="text-muted-foreground">{searchedAgo}</p>}
          </div>
        </div>
        {!isNarrow && next}
        <RowMenu row={row} isLatest={isLatest} describedBy={describedBy} actions={actions} />
      </div>
      <Collapsible>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 [@media(pointer:coarse)]:gap-y-3">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              aria-describedby={describedBy}
              className={DISCLOSURE_TRIGGER}
            >
              <ChevronRight
                className="transition-transform group-data-[state=open]:rotate-90"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {t('search', 'showQuery')}
            </Button>
          </CollapsibleTrigger>
          <Retry row={row} describedBy={describedBy} projectId={actions.projectId} onRetry={actions.onRetry} />
        </div>
        <CollapsibleContent>
          <Details row={row} />
        </CollapsibleContent>
      </Collapsible>
      {isNarrow && next && <div className="mt-2 [@media(pointer:coarse)]:mt-3">{next}</div>}
    </div>
  );
}
