/**
 * The article list of Extraction and of Quality: one table for both kinds.
 *
 * The status of a row is the article's stage and, before consensus, the
 * reader's own work (`useArticleStatuses`); the dashboard counts the same.
 * Column widths, row windowing, AI batches and the keyboard are shared, so a
 * change to the list reaches both.
 */
import {useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {useNavigate} from 'react-router';
import {Search} from 'lucide-react';

import {BatchDetailsSheet} from '@/components/extraction/batch/BatchDetailsSheet';
import {BatchSelectionBar} from '@/components/extraction/batch/BatchSelectionBar';
import {useBatchRowStatus} from '@/components/extraction/batch/useBatchRowStatus';
import {ErrorState} from '@/components/patterns/ErrorState';
import {
  ActiveFilterChips,
  buildActiveFiltersList,
  ColumnResizeHandle,
  EmptyListState,
  FilterButtonWithPopover,
  isFilterValueEmpty,
  ListCount,
  ListDisplaySortPopover,
  ListFilterPanel,
  ListToolbarSearch,
  ResponsiveList,
  SortIconHeader,
  useResizableTableColumns,
  type FilterValues,
} from '@/components/shared/list';
import {Table, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArticleSelection} from '@/hooks/extraction/useArticleSelection';
import {useArticleStatuses} from '@/hooks/hitl/useArticleStatuses';
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {nextStepFor} from '@/lib/runs/nextStep';
import {useAuth} from '@/contexts/AuthContext';
import {useIsNarrow} from '@/hooks/use-mobile';
import {useListKeyboardShortcuts} from '@/hooks/useListKeyboardShortcuts';
import type {ReviewKind} from '@/lib/comparison/permissions';
import {t} from '@/lib/copy';
import {withScopeParam, type ListScope} from '@/lib/scope';
import {TABLE_CELL_CLASS} from '@/lib/table-constants';
import {ArticleStatusLegend} from './ArticleStatusMark';
import {COLUMN_CLASS, COLUMN_WIDTHS_KEY, DEFAULT_COLUMN_WIDTHS, storedColumnWidths} from './articleColumns';
import {
  filterFields,
  filterArticles,
  INITIAL_FILTERS,
  SORT_OPTIONS,
  sortArticles,
  type SortDirection,
  type SortField,
} from './articleFilters';
import {HITLArticleCards, HITLArticleTableRows} from './HITLArticleRows';
import {HITLHeaderCheckbox} from './HITLHeaderCheckbox';
import {ListSkeleton} from './ListSkeleton';
import {NoArticles} from './NoArticles';

const HEAD_TEXT = 'text-[11px] font-medium text-muted-foreground uppercase tracking-wider';

interface Props {
  kind: ReviewKind;
  projectId: string;
  templateId: string;
  /** The scope the list shows; row links carry it to the run screen. */
  scope: ListScope;
  rowActionHref: (articleId: string) => string;
  /** False for somebody who may only look. */
  canAnswer: boolean;
  /** The active tool's declared data; only `scope_rules` is read. Absent (extraction) = nothing excluded. */
  templateSchema?: Record<string, unknown> | null;
  /**
   * Start of the toolbar, on one row with search at every width (the quality
   * tool switch). Like `toolbarActions` it also shows while the list loads,
   * fails or is empty: switching tools is how a person leaves such a list.
   */
  toolbarLeading?: ReactNode;
  /** End of the toolbar: export, engine. */
  toolbarActions?: ReactNode;
}

export function HITLArticleTable({
  kind,
  projectId,
  templateId,
  scope,
  rowActionHref,
  canAnswer,
  templateSchema,
  toolbarLeading,
  toolbarActions,
}: Props) {
  const navigate = useNavigate();
  const isNarrow = useIsNarrow();
  const searchInputRef = useRef<HTMLInputElement>(null);
  // State, not a ref: the row window subscribes to the element once it exists.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);

  const read = useArticleStatuses({kind, projectId, templateId, templateSchema, scope});
  const articles = read.state === 'ready' ? read.articles : [];
  const standingOf = read.state === 'ready' ? read.standingOf : () => ({status: 'todo' as const, percent: 0});

  const statuses = read.state === 'ready' ? read.statuses : [];
  const fields = filterFields(statuses);
  const {user} = useAuth();
  const next = nextStepFor(useProjectMembers(projectId).data, user?.id);

  const [batchIdForSheet, setBatchIdForSheet] = useState<string | null>(null);
  const {activeBatch, rowStatus} = useBatchRowStatus(projectId, templateId);

  const [search, setSearch] = useState('');
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [filterValues, setFilterValues] = useState<FilterValues>(INITIAL_FILTERS);
  const [sortField, setSortField] = useState<SortField>('created_at');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const visible = sortArticles(filterArticles(articles, search, filterValues, standingOf), sortField, sortDirection, standingOf);

  const [columnWidths, setColumnWidths] = useState(storedColumnWidths);
  const {getHandleProps} = useResizableTableColumns({
    columnWidths,
    setColumnWidths,
    defaultColumnWidths: DEFAULT_COLUMN_WIDTHS,
    storageKey: COLUMN_WIDTHS_KEY,
  });
  const getColumnStyle = (columnId: string): CSSProperties => ({width: columnWidths[columnId]});

  const titleById = new Map(articles.map((a) => [a.id, a.title ?? t('qa', 'untitledArticle')]));
  const {
    selectedIds,
    isAllSelected,
    isIndeterminate,
    selectedCount,
    toggleArticle,
    selectAll,
    selectFiltered,
    deselectAll,
    isSelected,
    hasActiveFilters: rowsAreFiltered,
  } = useArticleSelection({
    allArticleIds: articles.map((a) => a.id),
    visibleArticleIds: visible.map((a) => a.id),
  });

  const activeFiltersCount =
    (search.trim() ? 1 : 0) + fields.filter((f) => !isFilterValueEmpty(filterValues[f.id])).length;
  const clearAllFilters = () => {
    setSearch('');
    setFilterValues(INITIAL_FILTERS);
  };
  const clearFilterField = (fieldId: string) =>
    setFilterValues((prev) => ({...prev, [fieldId]: INITIAL_FILTERS[fieldId]}));

  useListKeyboardShortcuts({
    searchInputRef,
    setFilterPopoverOpen,
    filterPopoverOpen,
    deselectAll,
    selectedCount,
    hasActiveFilters: activeFiltersCount > 0,
    selectAll,
    selectFiltered,
  });

  const handleSort = (field: SortField) => {
    setSortDirection(sortField === field && sortDirection === 'desc' ? 'asc' : 'desc');
    setSortField(field);
  };

  /** A state without rows, under the two toolbar slots. */
  const withoutRows = (content: ReactNode, testId?: string) => (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid={testId}>
      {(toolbarLeading || toolbarActions) && (
        <div className="@container/listbar flex shrink-0 items-center gap-2">
          {toolbarLeading}
          {toolbarActions && <div className="ml-auto flex items-center gap-2">{toolbarActions}</div>}
        </div>
      )}
      {content}
    </div>
  );

  if (read.state === 'signedOut') return withoutRows(<ErrorState message={t('extraction', 'progressUnavailable')} />);
  if (read.state === 'error') {
    return withoutRows(
      <ErrorState
        message={t('hitl', read.failed === 'articles' ? 'articlesError' : 'progressError')}
        onRetry={read.retry}
      />,
    );
  }
  if (read.state === 'loading') {
    return withoutRows(<ListSkeleton />, `hitl-${kind}-table-loading`);
  }
  if (articles.length === 0) {
    return withoutRows(<NoArticles projectId={projectId} />, `hitl-${kind}-table-empty`);
  }

  const sortedBy = (field: SortField) => (sortField === field ? sortDirection : null);
  const selectAllLabel = t('extraction', rowsAreFiltered ? 'tableSelectFiltered' : 'tableSelectAll');
  const rows = {
    kind,
    articles: visible,
    scroller,
    standingOf,
    batchStatus: rowStatus,
    canAnswer,
    next,
    isSelected,
    onToggle: toggleArticle,
    onOpen: (articleId: string) => navigate(withScopeParam(rowActionHref(articleId), scope)),
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid={`hitl-${kind}-table`}>
      <div className="flex flex-col gap-2 shrink-0">
        <div
          data-testid={`hitl-${kind}-toolbar`}
          className="@container/listbar flex w-full flex-wrap items-center gap-2"
        >
          {/* Leading control + search share one row at every width; below
              `md` the filter/display/actions wrap onto the next row. */}
          <div className="flex min-w-0 basis-full items-center gap-2 md:min-w-80 md:flex-1">
            {toolbarLeading}
            <ListToolbarSearch
              ref={searchInputRef}
              className="w-auto min-w-0 flex-1"
              placeholder={t('extraction', 'tableSearchPlaceholderShortcut')}
              value={search}
              onChange={setSearch}
            />
          </div>
          <FilterButtonWithPopover
            open={filterPopoverOpen}
            onOpenChange={setFilterPopoverOpen}
            activeCount={activeFiltersCount}
            label={t('shared', 'listFilter')}
          >
            <ListFilterPanel fields={fields} values={filterValues} onChange={setFilterValues} />
          </FilterButtonWithPopover>
          <ListDisplaySortPopover
            sortOptions={SORT_OPTIONS}
            sortField={sortField}
            sortDirection={sortDirection}
            onSortFieldChange={(v) => setSortField(v as SortField)}
            onSortDirectionChange={() => setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'))}
            orderLabel={t('extraction', 'tableOrdering')}
            tooltipLabel={t('extraction', 'tableDisplayAndSort')}
            ariaLabel={t('extraction', 'tableDisplayOptions')}
          />
          {toolbarActions}
          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {selectedCount > 0 ? (
              <BatchSelectionBar
                projectId={projectId}
                templateId={templateId}
                selectedIds={new Set([...selectedIds].filter((id) => titleById.has(id)))}
                scope={scope}
                titleById={titleById}
                onClear={deselectAll}
                activeBatch={activeBatch}
                onViewBatch={setBatchIdForSheet}
              />
            ) : (
              <ListCount visible={visible.length} total={articles.length} label={t('extraction', 'tableArticlesCount')} />
            )}
          </div>
        </div>
        <ActiveFilterChips
          filters={buildActiveFiltersList(fields, filterValues, Object.fromEntries(fields.map((f) => [f.id, f.label])))}
          onClearField={clearFilterField}
          onClearAll={clearAllFilters}
          clearAllLabel={t('extraction', 'tableClearAll')}
          removeFilterAriaLabel={(label) => t('extraction', 'tableRemoveFilter').replace('{{label}}', label)}
        />
      </div>

      {visible.length === 0 ? (
        <EmptyListState
          icon={Search}
          title={t('extraction', 'tableNoArticles')}
          description={t('extraction', 'tableAdjustFilters')}
          actionLabel={t('extraction', 'tableClearFilters')}
          onAction={clearAllFilters}
        />
      ) : (
        <div
          ref={setScroller}
          className="@container/worklist flex min-h-0 flex-1 flex-col overflow-auto rounded-md border border-border/40"
        >
          <ResponsiveList
            isNarrow={isNarrow}
            tableContent={
              <Table
                containerClassName="overflow-visible"
                className="table-fixed w-max min-w-full"
                aria-rowcount={visible.length + 1}
              >
                <TableHeader className="sticky top-0 z-20 bg-background">
                  <TableRow className="hover:bg-transparent border-b border-border/40 h-8">
                    <TableHead className={`w-[40px] min-w-[40px] ${TABLE_CELL_CLASS} text-left align-middle`}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <div className="flex items-center">
                            <HITLHeaderCheckbox
                              checked={isAllSelected}
                              indeterminate={isIndeterminate}
                              onCheckedChange={(checked) => {
                                if (!checked) deselectAll();
                                else if (rowsAreFiltered) selectFiltered();
                                else selectAll();
                              }}
                              aria-label={selectAllLabel}
                            />
                          </div>
                        </TooltipTrigger>
                        <TooltipContent><p>{selectAllLabel}</p></TooltipContent>
                      </Tooltip>
                    </TableHead>
                    <TableHead className={`relative ${TABLE_CELL_CLASS}`} style={getColumnStyle('title')}>
                      <SortIconHeader
                        label={t('extraction', 'tableColumnTitle')}
                        direction={sortedBy('title')}
                        onSort={() => handleSort('title')}
                      />
                      <ColumnResizeHandle label={t('extraction', 'tableColumnTitle')} {...getHandleProps('title')} />
                    </TableHead>
                    <TableHead className={`relative ${COLUMN_CLASS.authors} ${TABLE_CELL_CLASS}`} style={getColumnStyle('authors')}>
                      <span className={HEAD_TEXT}>{t('extraction', 'tableColumnAuthors')}</span>
                      <ColumnResizeHandle label={t('extraction', 'tableColumnAuthors')} {...getHandleProps('authors')} />
                    </TableHead>
                    <TableHead className={`relative ${COLUMN_CLASS.year} ${TABLE_CELL_CLASS}`} style={getColumnStyle('year')}>
                      <SortIconHeader
                        label={t('extraction', 'tableColumnYear')}
                        direction={sortedBy('publication_year')}
                        onSort={() => handleSort('publication_year')}
                      />
                      <ColumnResizeHandle label={t('extraction', 'tableColumnYear')} {...getHandleProps('year')} />
                    </TableHead>
                    <TableHead className={`relative ${TABLE_CELL_CLASS}`} style={getColumnStyle('status')}>
                      <div className="flex items-center gap-1">
                        <SortIconHeader
                          label={t('extraction', 'tableColumnStatus')}
                          direction={sortedBy('status')}
                          onSort={() => handleSort('status')}
                        />
                        <ArticleStatusLegend statuses={statuses} />
                      </div>
                      <ColumnResizeHandle label={t('extraction', 'tableColumnStatus')} {...getHandleProps('status')} />
                    </TableHead>
                    <TableHead className={`relative ${TABLE_CELL_CLASS} text-center`} style={getColumnStyle('actions')}>
                      <span className={HEAD_TEXT}>{t('extraction', 'tableActions')}</span>
                      <ColumnResizeHandle label={t('extraction', 'tableActions')} {...getHandleProps('actions')} />
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <HITLArticleTableRows {...rows} getColumnStyle={getColumnStyle} />
              </Table>
            }
            cardContent={<HITLArticleCards {...rows} />}
          />
        </div>
      )}
      <BatchDetailsSheet batchId={batchIdForSheet} onOpenChange={(open) => !open && setBatchIdForSheet(null)} />
    </div>
  );
}
