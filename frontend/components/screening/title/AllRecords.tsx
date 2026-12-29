/**
 * Every record of a phase: search, the person's own answer (a viewer reads the outcome), row
 * checks and CSV export. Where the AI reads too, its match stands beside an answered record. Only under AI first
 * may the list go by match, in groups with their counts: elsewhere that would place an unanswered record. A record opens with a history step. Full text also has the reason, whether
 * there is a PDF, the filter on that (`pdf` in the address), Add PDFs and the export of excluded reports.
 */
import {Search} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {EmptyListState, ListCount, ListToolbarSearch} from '@/components/shared/list';
import {Button} from '@/components/ui/button';
import {useAiOrder, useAiResults} from '@/hooks/screening/useScreeningAi';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useListKeyboardShortcuts} from '@/hooks/useListKeyboardShortcuts';
import {t} from '@/lib/copy';
import {count, groupsByMatch, resultState} from '@/lib/screening/aiView';
import {fill} from '@/lib/reporting/fill';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {isAiFirst, isAiMatchOn} from '@/lib/screening/home';
import {missingPdfCount, readPdfFilter, writePdfFilter, type PdfFilter} from '@/lib/screening/pdfFilter';
import {PLACE_PARAMS} from '@/lib/screening/place';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {filterRecords, inQueueOrder, isReadOnly} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import {cn} from '@/lib/utils';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow} from '@/services/screeningService';

import {MatchFigure} from '../ai/MatchFigure';
import {BatchPdfAttachButton} from '../BatchPdfAttachDialog';
import {RecordBulkBar} from '../RecordBulkBar';
import {LoadingState, NoFullTexts, NoRecords, decisionLabel} from '../ScreeningParts';
import {queueFlagLabel, RECORD_STATUS_LABEL} from '../RecordStatusChip';
import {ExportExcludedReportsButton, MissingPdfsShortcut} from '../ScreeningToolbarActions';
import {AnswerMark} from './AnswerMark';
import {ListFrame} from './ListFrame';
import {answeredRow} from './RecordFrame';
import {RecordRows, useOpenRecord, type RecordColumn} from './RecordRows';

/** The reason that goes with what `Answered` shows, at full text. */
function reasonOf(row: ScreeningRecordRow, viewer: boolean): string | null {
  if (row.phase !== 'full_text') return null;
  return viewer ? row.outcome_exclusion_reason : row.my_exclusion_reason;
}

/** My answer; a viewer reads the outcome. Without one, why the record is where it is. */
function Answered({row, viewer}: {row: ScreeningRecordRow; viewer: boolean}) {
  const answer = viewer ? row.outcome : row.my_decision;
  if (answer) {
    return (
      <span className="flex items-center gap-1 whitespace-nowrap text-foreground">
        <AnswerMark answer={answer} />
        {decisionLabel(answer)}
      </span>
    );
  }
  const flag = queueFlagLabel(row.status, row.held_as_duplicate, row.selected_elsewhere);
  // A reviewer's empty cell is a record still to answer, or one that needs no answer of theirs.
  const why = flag ?? (viewer ? RECORD_STATUS_LABEL[row.status] : null);
  return why ? <span className="text-muted-foreground">{t('screening', why)}</span> : null;
}

const source = (row: ScreeningRecordRow) =>
  row.ingestion_source ? prismaSourceLabel(row.ingestion_source) : null;

/** The search text and order a record was opened with, by list, until the list shows again. */
const leftAs = new Map<string, {search: string; isByMatch: boolean}>();

/** What one request takes. */
const MOST_RESULTS = 100;

interface AllRecordsProps {
  phase: ScreeningPhase;
  projectId: string;
  config: ScreeningConfigRead;
}

export function AllRecords({phase, projectId, config}: AllRecordsProps) {
  const isFullText = phase === 'full_text';
  const list = isFullText ? 'full_text' : 'all_records';
  const memory = `${projectId}:${list}`;
  const records = useScreeningRecords(projectId, phase, true);
  const [searchParams, setSearchParams] = useSearchParams();
  const pdf = isFullText ? readPdfFilter(searchParams) : null;
  const goTo = (change: (params: URLSearchParams) => void, options?: {replace: boolean}) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      change(next);
      return next;
    }, options);
  const setPdf = (value: PdfFilter | null) => goTo((params) => writePdfFilter(params, value), {replace: true});
  const [search, setSearch] = useState(() => leftAs.get(memory)?.search ?? '');
  const [wantsMatch, setWantsMatch] = useState(() => leftAs.get(memory)?.isByMatch ?? false);
  useEffect(() => {
    leftAs.delete(memory);
  }, [memory]);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const sortRef = useRef<HTMLButtonElement>(null);
  const openRecord = useOpenRecord(projectId, list);
  const open = (row: ScreeningRecordRow) => {
    leftAs.set(memory, {search, isByMatch: wantsMatch});
    openRecord(row);
  };
  const viewer = isReadOnly(config);

  const rows = records.data?.rows ?? [];
  const canSort = !isFullText && isAiFirst(config) && config.can_review;
  const order = useAiOrder(projectId, canSort && wantsMatch);
  const inOrder = inQueueOrder(filterRecords(rows, {search, pdf}));
  const groups = order.data && canSort && wantsMatch ? groupsByMatch(inOrder, order.data) : null;
  const shown = groups ? groups.flatMap((group) => group.rows) : inOrder;
  const headings = groups
    ? new Map(
        groups.map(({name, rows: of}) => [
          of[0].assignment_id,
          fill(t('screeningAi', 'group'), {name, n: count(of.length)}),
        ]),
      )
    : undefined;
  /** Asked for what has no PDF, and everything has one. */
  const isComplete = pdf === 'missing' && missingPdfCount(rows) === 0;
  const selectShown = () => setCheckedIds(new Set(shown.map((row) => row.article_id)));

  useListKeyboardShortcuts({
    searchInputRef: searchRef,
    // This list has no filter popover.
    filterPopoverOpen: false,
    setFilterPopoverOpen: () => {},
    selectedCount: checkedIds.size,
    deselectAll: () => setCheckedIds(new Set()),
    selectAll: selectShown,
    selectFiltered: selectShown,
  });

  const hasMatch = !isFullText && isAiMatchOn(config) && config.can_review;
  const [seenIds, setSeenIds] = useState<readonly string[]>([]);
  const seen = new Set(seenIds);
  const matches = useAiResults(
    projectId,
    shown
      .filter((row) => seen.has(row.assignment_id) && row.my_decision !== null && row.status !== 'waiting')
      .slice(0, MOST_RESULTS)
      .map(answeredRow),
    hasMatch,
  );
  const matchOf = (row: ScreeningRecordRow, isNamed = false) => {
    const result = matches.get(row.assignment_id);
    if (!result) return null;
    if (result.state === 'shown' && typeof result.match === 'number') {
      return <MatchFigure match={result.match} aboveLine={result.above_line ?? null} isNamed={isNamed} />;
    }
    const state = resultState(result);
    return state && <span className="text-[13px] text-muted-foreground">{state}</span>;
  };

  // A full text has two columns more, and the title is what a row is found by: they come as the list widens.
  const columns: RecordColumn[] = [
    {
      header: t('screeningLists', 'columnYear'),
      className: 'hidden w-[64px] tabular-nums text-muted-foreground @md:table-cell',
      cell: (row) => row.publication_year,
    },
    {
      header: t('screeningLists', 'columnSource'),
      className: cn('hidden w-[120px] truncate text-muted-foreground', isFullText ? '@4xl:table-cell' : '@2xl:table-cell'),
      cell: source,
    },
    ...(isFullText
      ? [
          {
            header: t('screening', 'columnPdf'),
            className: 'hidden w-[80px] text-muted-foreground @2xl:table-cell',
            cell: (row: ScreeningRecordRow) => t('screening', row.has_pdf ? 'pdfAttached' : 'pdfMissing'),
          },
        ]
      : []),
    {
      header: t('screeningLists', viewer ? 'columnOutcome' : 'columnAnswer'),
      className: isFullText ? 'w-[136px] @2xl:w-[180px] @4xl:w-[220px]' : 'w-[136px]',
      cell: (row) => {
        const reason = reasonOf(row, viewer);
        return (
          <>
            <Answered row={row} viewer={viewer} />
            {reason && <span className="block truncate text-muted-foreground">{reason}</span>}
          </>
        );
      },
    },
    ...(hasMatch ? [{header: t('screeningAi', 'title'), className: 'w-[136px] @2xl:w-[180px]', cell: (row: ScreeningRecordRow) => matchOf(row)}] : []),
  ];

  return (
    <ListFrame
      projectId={projectId}
      title={t('screeningLists', 'allRecordsTitle')}
      beside={
        // One field at every width: a narrower window keeps its focus and text.
        <ListToolbarSearch
          ref={searchRef}
          placeholder={t('screening', 'listSearchPlaceholder')}
          value={search}
          onChange={setSearch}
          className="md:w-72 md:min-w-0 md:flex-none"
        />
      }
    >
      {/* A later read that fails leaves the list as it was. */}
      {records.isPending ? (
        <LoadingState />
      ) : records.data === undefined ? (
        <ErrorState
          title={t('screening', 'loadErrorTitle')}
          message={screeningErrorMessage(records.error)}
          onRetry={() => void records.refetch()}
        />
      ) : rows.length === 0 ? (
        isFullText ? (
          <NoFullTexts
            onOpenTitle={() =>
              goTo((params) => {
                PLACE_PARAMS.forEach((name) => params.delete(name));
                params.set('screeningTab', 'title_abstract');
              })
            }
          />
        ) : (
          <NoRecords canImport={!viewer} />
        )
      ) : (
        <>
          {isFullText && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <MissingPdfsShortcut
                count={missingPdfCount(rows)}
                active={pdf === 'missing'}
                onToggle={() => setPdf(pdf === 'missing' ? null : 'missing')}
              />
              {/* Only an old address filters to the ones that have a PDF. */}
              {pdf === 'attached' && (
                <Button type="button" variant="outline" size="sm" onClick={() => setPdf(null)}>
                  {t('screening', 'showAllReports')}
                </Button>
              )}
              {!viewer && <BatchPdfAttachButton projectId={projectId} rows={rows} />}
              <ExportExcludedReportsButton rows={rows} />
            </div>
          )}
          <div className="flex h-7 shrink-0 items-center gap-2">
            {checkedIds.size === 0 ? (
              <ListCount visible={shown.length} total={rows.length} label={t('screening', 'listRecordsLabel')} />
            ) : (
              <RecordBulkBar rows={rows} checkedIds={checkedIds} />
            )}
            {canSort && (
              <Button
                ref={sortRef}
                type="button"
                variant={wantsMatch ? 'secondary' : 'outline'}
                size="sm"
                className="ml-auto shrink-0"
                aria-pressed={wantsMatch}
                onClick={() => setWantsMatch(!wantsMatch)}
              >
                {t('screeningAi', 'sortByMatch')}
              </Button>
            )}
          </div>
          {canSort && (
            <div role="status" className="flex shrink-0 items-center gap-2 text-[13px] text-foreground empty:hidden">
              {order.isLoading && <p>{t('screeningAi', 'orderLoading')}</p>}
              {order.isMissing && (
                <>
                  <p>{t('screeningAi', 'orderFailed')}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      void order.refetch();
                      // The button goes.
                      sortRef.current?.focus();
                    }}
                  >
                    {t('screeningRead', 'retry')}
                  </Button>
                </>
              )}
            </div>
          )}
          {shown.length === 0 ? (
            <EmptyListState
              icon={Search}
              title={t('screening', isComplete ? 'missingPdfsNone' : 'noRecordsMatch')}
              actionLabel={t('screening', isComplete ? 'showAllReports' : 'clearFilters')}
              onAction={() => {
                setSearch('');
                if (pdf) setPdf(null);
              }}
              className="flex flex-col items-center justify-center px-4 py-16"
            />
          ) : (
            <RecordRows
              memory={memory}
              rows={shown}
              headings={headings}
              subtitle={(row) =>
                isFullText ? (
                  <span className="flex gap-2">
                    {row.first_author && <span className="truncate">{row.first_author}</span>}
                    <span className="shrink-0 @2xl:hidden">
                      {t('screeningLists', row.has_pdf ? 'cardPdf' : 'cardNoPdf')}
                    </span>
                  </span>
                ) : (
                  row.first_author
                )
              }
              columns={columns}
              card={(row) => ({
                body: (
                  <>
                    <span className="truncate text-[13px] text-muted-foreground">
                      {row.first_author
                        ? recordName(row.first_author, row.publication_year, row.title)
                        : row.publication_year}
                    </span>
                    {hasMatch && matchOf(row, true)}
                    {reasonOf(row, viewer) && (
                      <span className="truncate text-[13px] text-muted-foreground">{reasonOf(row, viewer)}</span>
                    )}
                    {isFullText && (
                      <span className="text-[13px] text-muted-foreground">
                        {t('screeningLists', row.has_pdf ? 'cardPdf' : 'cardNoPdf')}
                      </span>
                    )}
                  </>
                ),
                aside: (
                  <span className="shrink-0 text-[13px]">
                    <Answered row={row} viewer={viewer} />
                  </span>
                ),
              })}
              checks={{ids: checkedIds, onChange: setCheckedIds}}
              onOpen={open}
              onSeen={hasMatch ? setSeenIds : undefined}
            />
          )}
        </>
      )}
    </ListFrame>
  );
}
