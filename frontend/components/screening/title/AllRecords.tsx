/**
 * Every record of title and abstract: search, the person's own answer (a viewer reads the
 * outcome), row checks and CSV export. A record opens with a history step.
 */
import {Search} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {EmptyListState, ListCount, ListToolbarSearch} from '@/components/shared/list';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useListKeyboardShortcuts} from '@/hooks/useListKeyboardShortcuts';
import {t} from '@/lib/copy';
import {recordName} from '@/lib/screening/answerQueue';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {filterRecords, isReadOnly, sortRecords} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

import {LoadingState, NoRecords, decisionLabel} from '../ScreeningParts';
import {queueFlagLabel, RECORD_STATUS_LABEL} from '../RecordStatusChip';
import {RecordBulkBar} from '../ScreeningRecordTable';
import {AnswerMark} from './AnswerMark';
import {ListFrame} from './ListFrame';
import {RecordRows, useOpenRecord, type RecordColumn} from './RecordRows';

/** My answer; a viewer reads the outcome. Without one, why the record is where it is. */
function Answered({row, viewer}: {row: ScreeningRecordRow; viewer: boolean}) {
  const answer = viewer ? row.outcome : row.my_decision;
  if (answer && answer !== 'not_retrieved') {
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

/** The search text a record was opened with, by project, until the list shows again. */
const searchedFor = new Map<string, string>();

export function AllRecords({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const records = useScreeningRecords(projectId, 'title_abstract', true);
  const [search, setSearch] = useState(() => searchedFor.get(projectId) ?? '');
  useEffect(() => {
    searchedFor.delete(projectId);
  }, [projectId]);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const openRecord = useOpenRecord(projectId, 'all_records');
  const open = (row: ScreeningRecordRow) => {
    searchedFor.set(projectId, search);
    openRecord(row);
  };
  const viewer = isReadOnly(config);

  const rows = records.data?.rows ?? [];
  const shown = sortRecords(filterRecords(rows, {search, filters: {}, status: 'all'}), 'queue', 'asc');
  const selectShown = () => setCheckedIds(new Set(shown.map((row) => row.article_id)));

  useListKeyboardShortcuts({
    searchInputRef: searchRef,
    // This list has no filters.
    filterPopoverOpen: false,
    setFilterPopoverOpen: () => {},
    selectedCount: checkedIds.size,
    deselectAll: () => setCheckedIds(new Set()),
    selectAll: selectShown,
    selectFiltered: selectShown,
  });

  const columns: RecordColumn[] = [
    {
      header: t('screeningLists', 'columnYear'),
      className: 'hidden w-[64px] tabular-nums text-muted-foreground @md:table-cell',
      cell: (row) => row.publication_year,
    },
    {
      header: t('screeningLists', 'columnSource'),
      className: 'hidden w-[120px] truncate text-muted-foreground @2xl:table-cell',
      cell: source,
    },
    {
      header: t('screeningLists', viewer ? 'columnOutcome' : 'columnAnswer'),
      className: 'w-[136px]',
      cell: (row) => <Answered row={row} viewer={viewer} />,
    },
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
        <NoRecords canImport={!viewer} />
      ) : (
        <>
          <div className="flex h-7 shrink-0 items-center gap-2">
            {checkedIds.size === 0 ? (
              <ListCount visible={shown.length} total={rows.length} label={t('screening', 'listRecordsLabel')} />
            ) : (
              <RecordBulkBar rows={rows} checkedIds={checkedIds} />
            )}
          </div>
          {shown.length === 0 ? (
            <EmptyListState
              icon={Search}
              title={t('screening', 'noRecordsMatch')}
              actionLabel={t('screening', 'clearFilters')}
              onAction={() => setSearch('')}
              className="flex flex-col items-center justify-center px-4 py-16"
            />
          ) : (
            <RecordRows
              memory={`${projectId}:all_records`}
              rows={shown}
              subtitle={(row) => row.first_author}
              columns={columns}
              card={(row) => ({
                body: (
                  <span className="truncate text-[13px] text-muted-foreground">
                    {row.first_author
                      ? recordName(row.first_author, row.publication_year, row.title)
                      : row.publication_year}
                  </span>
                ),
                aside: (
                  <span className="shrink-0 text-[13px]">
                    <Answered row={row} viewer={viewer} />
                  </span>
                ),
              })}
              checks={{ids: checkedIds, onChange: setCheckedIds}}
              onOpen={open}
            />
          )}
        </>
      )}
    </ListFrame>
  );
}
