import type {CSSProperties} from "react";
import type {LucideIcon} from "lucide-react";
import {useEffect, useMemo, useRef, useState} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {Checkbox} from "@/components/ui/checkbox";
import {FileText, FileUp, Import, Plus, Search} from "lucide-react";
import {Table, TableHead, TableHeader, TableRow} from "@/components/ui/table";
import {Separator} from "@/components/ui/separator";
import {IconButton} from "@/components/patterns/IconButton";
import {toast} from "sonner";
import {fetchArticleIdsWithMainFile} from "@/services/articlesService";
import {deleteArticles} from "@/services/articleListService";
import {invalidateScreening} from "@/lib/query-keys/screening";
import {useProjectMemberRole} from "@/hooks/useProjectMemberRole";
import {canEditArticles} from "@/types/project";
import {t, tn} from "@/lib/copy";
import {focusableUntilBlur} from "@/lib/dialogOpener";
import {TABLE_CELL_CLASS} from "@/lib/table-constants";
import {useListKeyboardShortcuts} from "@/hooks/useListKeyboardShortcuts";
import type {FilterValues} from "@/components/shared/list";
import {
    ActiveFilterChips,
    buildActiveFiltersList,
    EmptyListState,
    FilterButtonWithPopover,
    ListCount,
    ListDisplaySortPopover,
    ListFilterPanel,
    type OptionSearch,
    SortIconHeader,
    ListToolbarSearch,
    ResponsiveList,
    useResizableTableColumns,
    ColumnResizeHandle,
} from "@/components/shared/list";
import {useIsNarrow} from '@/hooks/use-mobile';
import {ArticleFileUploadDialogNew} from "./ArticleFileUploadDialogNew";
import {ArticlesListDialogs} from "./ArticlesListDialogs";
import {ArticleExtrasNotice} from "./ArticleExtrasNotice";
import {ArticlesExportDialog} from "./ArticlesExportDialog";
import {ArticlesSelectionBar} from "./ArticlesSelectionBar";
import {ExternalSelectionEntry} from "./ExternalSelectionEntry";
import {ArticlesCardList} from "./ArticlesCardList";
import {ARTICLE_COLUMN_CLASS} from './articleColumnClasses';
import {
    ARTICLES_FILTER_FIELDS,
    DEFAULT_COLUMN_WIDTHS,
    DEFAULT_SORT,
    DEFAULT_VISIBLE_COLUMNS,
    INITIAL_ARTICLES_FILTER_VALUES,
    TABLE_COLUMNS,
} from "./articlesListConfig";
import {ArticlesTableRows} from "./ArticlesTableRow";
import {ImportMenu, type ImportMethod} from "./ImportMenu";
import {useImportSelect} from "@/hooks/articles/useImportSelect";
import {useSourcesQuery} from "@/hooks/protocol/useProtocolQuery";
import {ProjectEntryActions} from "@/components/articles/ProjectEntryActions";
import {Button} from "@/components/ui/button";
import {EligibilityLink} from "@/components/protocol/EligibilityLink";
import {useRecordSource} from "@/hooks/screening/useRecordSource";
import {useArticleExtras} from "@/hooks/shared/useArticleExtras";
import type {LibraryArticle} from "@/lib/libraryArticle";
import {
    articleFacets,
    articleSearchTexts,
    filterArticles,
    SEARCH_EXTRAS,
    sortArticles,
    type SortDirection,
    type SortField,
} from "@/lib/articlesListFilter";

const VISIBLE_COLUMNS_KEY = "articles-list-visible-columns-v3";
const COLUMN_WIDTHS_KEY = "articles-list-column-widths-v3";

interface ArticlesListProps {
  articles: LibraryArticle[];
    /** Left out unless the filter shows them; null when the read failed, and then all are listed. */
    removedDuplicateIds: readonly string[] | null;
  onArticleClick: (articleId: string) => void;
  projectId: string;
  onArticlesChange: () => void;
    /** Opens the dialog of the chosen import method (owned by ProjectView). */
    onOpenImport: (method: ImportMethod) => void;
    /** Opens the article editor panel (toolbar "Add" and the empty state). */
    onOpenAddArticle: () => void;
    /** Opens Sources, from an empty list of a project that plans its databases. */
    onOpenSources?: () => void;
}

/**
 * One toolbar action: the chrome icon button, its tooltip, and its accessible
 * name from a single `label`. `children` is the trigger when the action opens a
 * menu instead of firing directly.
 */
function ToolbarAction({
                           label,
                           icon: Icon,
                           onClick,
                           disabled,
                           className,
                           children,
                       }: {
    label: string;
    icon: LucideIcon;
    onClick?: () => void;
    disabled?: boolean;
    className?: string;
    children?: (button: React.ReactNode) => React.ReactNode;
}) {
    const button = (
        <IconButton
            label={label}
            side="bottom"
            onClick={onClick}
            disabled={disabled}
            className={className}
            icon={<Icon className="h-4 w-4" strokeWidth={1.5}/>}
        />
    );
    return <>{children ? children(button) : button}</>;
}

export function ArticlesList({
                                 articles,
                                 removedDuplicateIds,
                                 onArticleClick,
                                 projectId,
                                 onArticlesChange,
                                 onOpenImport,
                                 onOpenAddArticle,
                                 onOpenSources,
                             }: ArticlesListProps) {
    const isNarrow = useIsNarrow();
    const queryClient = useQueryClient();
    // Deleting is manager-only on the server; reviewers get no Delete control.
    const {isManager, role} = useProjectMemberRole(projectId);
    // Only an empty list offers the planned searches: no other one asks the protocol.
    const mayRunPlanned = articles.length === 0 && canEditArticles(role);
    const {read: plan} = useSourcesQuery(projectId, mayRunPlanned);
    const hasPlanned = mayRunPlanned && (plan?.databases.some((name) => name.trim() !== '') ?? false);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedArticles, setSelectedArticles] = useState<Set<string>>(new Set());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [articleToDelete, setArticleToDelete] = useState<string | null>(null);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [articleToUpload, setArticleToUpload] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
    const [exportDialogOpen, setExportDialogOpen] = useState(false);
    const [scroller, setScroller] = useState<HTMLElement | null>(null);

    const searchInputRef = useRef<HTMLInputElement>(null);
    const selectImport = useImportSelect(onOpenImport);

    // Which articles have a MAIN PDF: re-read with the list, one read per project.
    // `ids` is null after a failed read, so the list never gives a wrong answer.
    const [mainFiles, setMainFiles] = useState<{projectId: string; ids: ReadonlySet<string> | null} | null>(null);
    useEffect(() => {
        if (articles.length === 0) return;
        let current = true;
        void fetchArticleIdsWithMainFile(projectId).then((result) => {
            if (current) setMainFiles({projectId, ids: result.ok ? new Set(result.data) : null});
        });
        return () => {
            current = false;
        };
    }, [articles, projectId]);
    const loadedMainFiles = mainFiles?.projectId === projectId ? mainFiles : null;
    const mainFileIds = loadedMainFiles?.ids ?? null;
    const pdfStatusFailed = articles.length > 0 && loadedMainFiles !== null && loadedMainFiles.ids === null;

    // State for sort and filters
  const [chosenSort, setSort] = useState<{field: SortField; direction: SortDirection}>(DEFAULT_SORT);
    // Sorting by PDF needs a known PDF status: without it, the default sort applies.
    const pdfSortUnavailable = mainFileIds === null;
    const {field: sortField, direction: sortDirection} =
        chosenSort.field === 'has_main_file' && pdfSortUnavailable ? DEFAULT_SORT : chosenSort;
    const toggleSortDirection = () =>
        setSort({field: sortField, direction: sortDirection === 'asc' ? 'desc' : 'asc'});
    const [chosenFilterValues, setFilterValues] = useState<FilterValues>(INITIAL_ARTICLES_FILTER_VALUES);
    // The PDF filter needs a known PDF status: without it, it is disabled and set aside.
    const filterValues = mainFileIds ? chosenFilterValues : {...chosenFilterValues, has_main_file: []};
    const showsRemoved = removedDuplicateIds === null || ((filterValues.removed_duplicates as string[] | undefined) ?? []).length > 0;
    const listed = useMemo(() => {
        if (showsRemoved || !removedDuplicateIds?.length) return articles;
        const removed = new Set(removedDuplicateIds);
        return articles.filter((article) => !removed.has(article.id));
    }, [articles, removedDuplicateIds, showsRemoved]);
    const sourceOf = useRecordSource(projectId);
    const sourceOptions = [...new Set(listed.map((article) => sourceOf(article.id, article.ingestion_source)))]
        .filter((name) => name !== t('screening', 'sourceUnread'))
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({value: name, label: name}));
    const offeredFields = ARTICLES_FILTER_FIELDS.filter((field) => field.id !== 'removed_duplicates' || removedDuplicateIds?.length);
    const filterFields = offeredFields.map((field) => {
        if (field.id === 'has_main_file') return {...field, disabled: mainFileIds === null};
        return field.id === 'ingestion_source' ? {...field, options: sourceOptions} : field;
    });
    const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
    // Held here: the filter popover goes while Sources is shown.
    const [optionSearch, setOptionSearch] = useState<OptionSearch>(null);
    // Whoever closed the popover, a key included: opened again, none of its lists is open.
    if (!filterPopoverOpen && optionSearch !== null) setOptionSearch(null);

    // Visible columns
    const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(() => {
        if (typeof window === "undefined") return {...DEFAULT_VISIBLE_COLUMNS};
        try {
            const stored = localStorage.getItem(VISIBLE_COLUMNS_KEY);
            if (!stored) return {...DEFAULT_VISIBLE_COLUMNS};
            const parsed = JSON.parse(stored) as Record<string, boolean>;
            return {...DEFAULT_VISIBLE_COLUMNS, ...parsed};
        } catch (_) {
            return {...DEFAULT_VISIBLE_COLUMNS};
        }
  });

    // Resizable column widths (persisted in localStorage)
    const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => {
        if (typeof window === 'undefined') return DEFAULT_COLUMN_WIDTHS;
        try {
            const stored = localStorage.getItem(COLUMN_WIDTHS_KEY);
            if (stored) {
                const parsed = JSON.parse(stored) as Record<string, number>;
                const merged = {...DEFAULT_COLUMN_WIDTHS, ...parsed};
                // Avoid title column too narrow (overlap): saved value < 120 is ignored
                if (merged.title < 120) merged.title = DEFAULT_COLUMN_WIDTHS.title;
                return merged;
            }
        } catch (_) {
            // Ignore JSON parse or localStorage errors; use defaults
        }
        return {...DEFAULT_COLUMN_WIDTHS};
    });
    const {getHandleProps} = useResizableTableColumns({
        columnWidths,
        setColumnWidths,
        defaultColumnWidths: DEFAULT_COLUMN_WIDTHS,
        storageKey: COLUMN_WIDTHS_KEY,
    });

    /** Single source of truth for column widths (header and body). */
    const getColumnStyle = (columnId: string): CSSProperties => {
        if (columnId === 'title') {
            const wTitle = columnWidths.title ?? DEFAULT_COLUMN_WIDTHS.title;
            return {width: wTitle, minWidth: wTitle};
        }
        const w = columnWidths[columnId] ?? DEFAULT_COLUMN_WIDTHS[columnId];
        return {width: w, minWidth: 80};
    };

  const handleSort = (field: SortField) => {
    if (sortField === field) toggleSortDirection();
    else setSort({field, direction: 'asc'});
  };

    // Clear single filter field (for chip clear)
    const clearFilterField = (fieldId: string) => {
        const field = ARTICLES_FILTER_FIELDS.find(f => f.id === fieldId);
        if (!field) return;
        setFilterValues(prev => ({
            ...prev,
            [fieldId]:
                field.type === 'categorical' || field.type === 'facetMultiSelect'
                    ? []
                    : field.type === 'numericRange'
                        ? {}
                        : '',
        }));
    };

    const clearAllFilters = () => {
        setSearchTerm('');
        setFilterValues(INITIAL_ARTICLES_FILTER_VALUES);
    };

    // Suggestions of the filter panel (derived from the listed articles)
    const facetedValues = articleFacets(listed);

    const activeFiltersList = buildActiveFiltersList(ARTICLES_FILTER_FIELDS, filterValues);

    // Visible columns toggle
    const toggleColumn = (column: string) => {
    setVisibleColumns(prev => ({
      ...prev,
      [column]: !prev[column]
    }));
  };

    useEffect(() => {
        try {
            localStorage.setItem(VISIBLE_COLUMNS_KEY, JSON.stringify(visibleColumns));
        } catch (_) {
            // Ignore localStorage errors
        }
    }, [visibleColumns]);

  // Handle article selection
  const handleSelectArticle = (articleId: string, checked: boolean) => {
    const newSelected = new Set(selectedArticles);
    if (checked) {
      newSelected.add(articleId);
    } else {
      newSelected.delete(articleId);
    }
    setSelectedArticles(newSelected);
  };

  // Delete single article
  const handleDeleteArticle = async (articleId: string) => {
    setDeleting(true);
    const result = await deleteArticles(projectId, {mode: 'ids', ids: [articleId]});
    setDeleting(false);
    setDeleteDialogOpen(false);
    setArticleToDelete(null);

    if (!result.ok) {
      toast.error(t('articles', 'listErrorDeletingArticle'));
      return;
    }

      toast.success(t('articles', 'listArticleDeletedSuccess'));
    void invalidateScreening(queryClient, projectId);
    setSelectedArticles(prev => {
      const next = new Set(prev);
      next.delete(articleId);
      return next;
    });
    onArticlesChange();
  };

  // The selection can outlive its rows (deleted from a row menu, removed by a refetch or as a duplicate):
  // what is counted, exported and sent is only what the list still holds.
  const listedIds = new Set(listed.map(a => a.id));
  const selectedListedIds = Array.from(selectedArticles).filter(id => listedIds.has(id));

  // Delete multiple articles
  const handleBulkDelete = async () => {
    if (selectedListedIds.length === 0) return;

    setDeleting(true);
    const result = await deleteArticles(projectId, {mode: 'ids', ids: selectedListedIds});
    setDeleting(false);
    setBulkDeleteDialogOpen(false);

    if (!result.ok) {
      toast.error(t('articles', selectedListedIds.length === 1 ? 'listErrorDeletingArticle' : 'listErrorDeletingArticles'));
      return;
    }

      toast.success(tn('articles', result.data.deleted, 'listArticleDeletedSuccess', 'listArticlesDeletedSuccess'));
    setSelectedArticles(new Set());
    void invalidateScreening(queryClient, projectId);
    onArticlesChange();
  };

  const deleteTarget = articles.find((a) => a.id === articleToDelete);
  const openDeleteDialog = (articleId: string) => {
    setArticleToDelete(articleId);
    setDeleteDialogOpen(true);
  };

  const openUploadDialog = (articleId: string) => {
    setArticleToUpload(articleId);
    setUploadDialogOpen(true);
  };

  // Sort, then filter: a key press in the search only filters.
  // kept: useMemo, because the compiler merges these calls with the filter below
  // and would sort and lower-case all 25,000 articles again on every key press.
  const sortedArticles = useMemo(
    () => sortArticles(listed, sortField, sortDirection, mainFileIds),
    [listed, sortField, sortDirection, mainFileIds],
  );
  const searching = searchTerm !== '';
  // The first search reads the abstracts; they stay for the next one.
  const [hasSearched, setHasSearched] = useState(false);
  if (searching && !hasSearched) setHasSearched(true);
  const shownColumns = TABLE_COLUMNS.filter((col) => col.visibleKey == null || visibleColumns[col.visibleKey] === true);
  const extraColumns = [
    ...new Set([...(hasSearched ? SEARCH_EXTRAS : []), ...shownColumns.map((col) => col.extra).filter((column) => column !== undefined)]),
  ].sort();
  const extras = useArticleExtras(projectId, extraColumns);
  const isReadingExtras = extraColumns.length > 0 && (extras.isPending || extras.isPlaceholderData);
  const searchTexts = useMemo(
    () => (searching ? articleSearchTexts(listed, extras.data) : null),
    [searching, listed, extras.data],
  );
  const filteredArticles = filterArticles(sortedArticles, {searchTerm, searchTexts, values: filterValues, mainFileIds, sourceOf});

    const canExport = filteredArticles.length > 0 || selectedListedIds.length > 0;

  // Of the rows shown only: what was selected under another filter stays selected, and is counted.
  const areAllShownSelected = filteredArticles.length > 0 && filteredArticles.every(a => selectedArticles.has(a.id));
  const handleSelectAll = (checked: boolean) => {
    const next = new Set(selectedArticles);
    for (const {id} of filteredArticles) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    setSelectedArticles(next);
  };

    const hasActiveListFilters = activeFiltersList.length > 0 || !!searchTerm.trim();
    useListKeyboardShortcuts({
        searchInputRef,
        setFilterPopoverOpen,
        filterPopoverOpen,
        deselectAll: () => setSelectedArticles(new Set()),
        selectedCount: selectedListedIds.length,
        hasActiveFilters: hasActiveListFilters,
        selectAll: () => handleSelectAll(true),
        selectFiltered: () => handleSelectAll(true),
    });

    const showEmpty = filteredArticles.length === 0 && articles.length === 0;
    const emptyContent = showEmpty ? (
        <div
            className="flex flex-col items-center justify-center py-24 px-4 bg-muted/10 rounded-lg border border-dashed border-border/40">
            <FileText className="h-10 w-10 text-muted-foreground/30 mb-4" strokeWidth={1.2}/>
            <h3 className="text-base font-medium text-foreground mb-1.5 text-center">{t('articles', 'listNoArticlesYet')}</h3>
            <p className="text-[13px] text-muted-foreground text-center mb-8 max-w-xs mx-auto">
                {t('articles', role === 'viewer' ? 'viewerCannotAdd' : 'listStartByImporting')}
            </p>
            {role !== 'viewer' && (
                <div className="flex flex-col items-center gap-3">
                    <ProjectEntryActions projectId={projectId} onSelectImport={selectImport}
                                         onOpenAddArticle={onOpenAddArticle}
                                         onRunPlanned={hasPlanned ? onOpenSources : undefined}/>
                    <Button asChild variant="link" size="sm" className="text-muted-foreground hover:text-foreground">
                        <EligibilityLink>{t('articles', 'emptyEligibility')}</EligibilityLink>
                    </Button>
                </div>
            )}
        </div>
    ) : null;

    const rowActions = {
        canAttach: canEditArticles(role),
        canDelete: isManager,
        onOpen: onArticleClick,
        onSelect: handleSelectArticle,
        onUpload: openUploadDialog,
        onDelete: openDeleteDialog,
    };

    const tableContent = (
            <Table containerClassName="overflow-visible" className="table-fixed w-max min-w-full"
                   aria-rowcount={filteredArticles.length + 1}>
                      <TableHeader className="sticky top-0 z-10 bg-background">
                          <TableRow aria-rowindex={1} className="hover:bg-transparent border-b border-border/40 h-8">
                              <TableHead className="w-[40px] min-w-[40px] px-2 py-1.5 text-left align-middle">
                                  <Checkbox
                                      checked={areAllShownSelected}
                                      onCheckedChange={handleSelectAll}
                                      aria-label={t('articles', 'listSelectAll')}
                                  />
                              </TableHead>
                              {shownColumns.map((col) => (
                                  <TableHead
                                      key={col.id}
                                      className={`relative h-8 text-xs font-medium text-muted-foreground group/head ${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS[col.id] ?? ''}`}
                                      style={getColumnStyle(col.id)}
                                  >
                                      {col.sortField != null ? (
                                          <SortIconHeader
                                              label={col.label}
                                              direction={sortField === col.sortField ? sortDirection : null}
                                              onSort={() => handleSort(col.sortField!)}
                                              disabled={col.sortField === 'has_main_file' && pdfSortUnavailable}
                                              containerClassName="flex items-center gap-1 pr-4 min-w-0"
                                              labelClassName="text-[11px] font-medium text-muted-foreground uppercase tracking-wider"
                                              iconClassName={sortField === col.sortField ? 'h-3 w-3 text-foreground shrink-0' : 'h-3 w-3 text-muted-foreground opacity-50 shrink-0'}
                                          />
                                      ) : (
                                          <div className="pr-4 min-w-0">
                                              <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                                                  {col.label}
                                              </span>
                                          </div>
                                      )}
                                      <ColumnResizeHandle
                                          label={t('articles', 'listResizeColumn').replace('{{column}}', col.label)}
                                          {...getHandleProps(col.id)}
                                      />
                                  </TableHead>
                              ))}
                              <TableHead className="w-[40px] min-w-[40px] px-2 py-1.5 text-right"/>
                          </TableRow>
                      </TableHeader>
                      <ArticlesTableRows
                          sourceOf={sourceOf}
                          articles={filteredArticles}
                          scroller={scroller}
                          projectId={projectId}
                          visibleColumns={visibleColumns}
                          getColumnStyle={getColumnStyle}
                          selectedIds={selectedArticles}
                          mainFileIds={mainFileIds}
                          extras={extras.data}
                          actions={rowActions}
                      />
                  </Table>
    );

    const cardContent = (
        <ArticlesCardList articles={filteredArticles} sourceOf={sourceOf} scroller={scroller} selectedIds={selectedArticles} actions={rowActions}/>
    );

    const bodyContent = showEmpty ? emptyContent : (
        <ResponsiveList isNarrow={isNarrow} tableContent={tableContent} cardContent={cardContent}/>
    );

    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            <div className="flex flex-col gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-2 w-full">
                        <ListToolbarSearch
                            ref={searchInputRef}
                            placeholder={t('articles', 'listSearchPlaceholder')}
                            shortcut={['mod', 'F']}
                            value={searchTerm}
                            onChange={setSearchTerm}
                        />
                        <FilterButtonWithPopover
                            open={filterPopoverOpen}
                            onOpenChange={setFilterPopoverOpen}
                            activeCount={activeFiltersList.length + (searchTerm.trim() ? 1 : 0)}
                            label={t('shared', 'listFilter')}
                        >
                            <ListFilterPanel
                                fields={filterFields}
                                values={filterValues}
                                onChange={setFilterValues}
                                facetedValues={facetedValues}
                                optionSearch={optionSearch}
                                onOptionSearchChange={setOptionSearch}
                            />
                        </FilterButtonWithPopover>
                        <ListDisplaySortPopover
                            sortOptions={[
                                {value: 'title', label: t('articles', 'listColTitle')},
                                {value: 'authors', label: t('articles', 'listColAuthors')},
                                {value: 'journal_title', label: t('articles', 'listColJournal')},
                                {value: 'publication_year', label: t('articles', 'listColYear')},
                                {value: 'has_main_file', label: t('articles', 'listColPdf'), disabled: pdfSortUnavailable},
                                {value: 'created_at', label: t('articles', 'listColCreatedAt')},
                            ]}
                            sortField={sortField}
                            sortDirection={sortDirection}
                            onSortFieldChange={(v) => setSort({field: v as SortField, direction: sortDirection})}
                            onSortDirectionChange={toggleSortDirection}
                            orderLabel={t('articles', 'listOrdering')}
                            columns={[
                                {key: 'title', label: t('articles', 'listColTitle'), disabled: true},
                                ...TABLE_COLUMNS.filter((c) => c.visibleKey != null).map((c) => ({
                                    key: c.visibleKey as string,
                                    label: c.label,
                                })),
                            ]}
                            visibleKeys={visibleColumns}
                            onToggleColumn={(key) => toggleColumn(String(key))}
                            displayPropertiesLabel={t('articles', 'listDisplayProperties')}
                            tooltipLabel={t('articles', 'listDisplayAndSort')}
                            ariaLabel={t('articles', 'listDisplayOptions')}
                        />
                        {/* Actions sit on the same row as search, separated from the
                            view controls by a hairline: import / export / add. */}
                        <Separator orientation="vertical" className="h-4 bg-border/60"/>
                        <ToolbarAction label={t('articles', 'listImportArticles')} icon={Import}>
                            {(button) => <ImportMenu projectId={projectId} onSelect={selectImport}>{button}</ImportMenu>}
                        </ToolbarAction>
                        <ToolbarAction
                            label={t('articles', 'listExportArticles')}
                            icon={FileUp}
                            disabled={!canExport}
                            onClick={() => setExportDialogOpen(true)}
                        />
                        <ToolbarAction
                            label={t('articles', 'listAddArticle')}
                            icon={Plus}
                            disabled={!canEditArticles(role)}
                            onClick={onOpenAddArticle}
                            className="bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                        />
                        <ExternalSelectionEntry projectId={projectId} isManager={isManager}/>
                        <div className="flex items-center gap-2 ml-auto max-w-full shrink-0">
                            {selectedListedIds.length === 0 ? (
                                <ListCount
                                    visible={filteredArticles.length}
                                    total={listed.length}
                                    label={listed.length === 1 ? t('articles', 'listArticle') : t('articles', 'listArticles')}
                                />
                            ) : (
                                <ArticlesSelectionBar
                                    projectId={projectId} articleIds={selectedListedIds}
                                    isManager={isManager} deleting={deleting} onDelete={() => setBulkDeleteDialogOpen(true)}
                                    onSelected={() => { setSelectedArticles(new Set()); onArticlesChange(); }}
                                />
                            )}
                        </div>
                    </div>
                <ActiveFilterChips
                    filters={activeFiltersList}
                    onClearField={clearFilterField}
                    onClearAll={clearAllFilters}
                    clearAllLabel={t('articles', 'listClearAll')}
                    removeFilterAriaLabel={(label) => t('articles', 'listRemoveFilter').replace('{{label}}', label)}
                />
            </div>

            {pdfStatusFailed && (
                <p role="alert" className="shrink-0 text-[13px] text-destructive">{t('articles', 'listPdfStatusFailed')}</p>
            )}

            {removedDuplicateIds === null && (
                <p role="alert" className="shrink-0 text-[13px] text-destructive">{t('articles', 'listRemovedUnread')}</p>
            )}

            <ArticleExtrasNotice
                searching={searching}
                reading={isReadingExtras}
                failed={extras.isError}
                onRetry={() => void extras.refetch()}
            />

            <div
                ref={setScroller}
                role="region"
                aria-label={t('articles', 'listRegion')}
                className="flex min-h-0 flex-1 flex-col overflow-auto rounded-md border border-border/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
            {bodyContent}

            {/* Empty state after filters */}
            {filteredArticles.length === 0 && articles.length > 0 && !(searching && isReadingExtras) && (
                <EmptyListState
                    icon={Search}
                    title={t('articles', 'listNoMatchSearch')}
                    description={t('articles', 'listAdjustSearchOrClearFilters')}
                    actionLabel={t('articles', 'listClearAllFiltersButton')}
                    onAction={clearAllFilters}
                />
      )}
            </div>

            <ArticlesExportDialog
                open={exportDialogOpen}
                onOpenChange={setExportDialogOpen}
                projectId={projectId}
                currentListIds={filteredArticles.map((a) => a.id)}
                selectedIds={selectedListedIds}
                defaultArticleScope={selectedListedIds.length > 0 ? "selected" : "current_list"}
            />

      <ArticlesListDialogs
        deleteOpen={deleteDialogOpen}
        deleteTitle={deleteTarget && (deleteTarget.title || t('articles', 'listUntitled'))}
        onDeleteOpenChange={setDeleteDialogOpen}
        onConfirmDelete={() => articleToDelete && handleDeleteArticle(articleToDelete)}
        bulkOpen={bulkDeleteDialogOpen}
        onBulkOpenChange={setBulkDeleteDialogOpen}
        onConfirmBulkDelete={handleBulkDelete}
        bulkCount={selectedListedIds.length}
        deleting={deleting}
        afterDelete={() => focusableUntilBlur(scroller)}
      />

      {/* File Upload Dialog */}
      {articleToUpload && (
        <ArticleFileUploadDialogNew
          open={uploadDialogOpen}
          onOpenChange={setUploadDialogOpen}
          articleId={articleToUpload as string}
          projectId={projectId}
          onFileUploaded={onArticlesChange}
        />
      )}
        </div>
  );
}
