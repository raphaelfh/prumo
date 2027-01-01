/**
 * The rows of the Articles table. Above the windowing threshold only the rows
 * near the viewport mount (`useRecordWindow`); aria-rowindex keeps the place of
 * each in the whole list.
 */
import {Fragment, type CSSProperties} from "react";
import {MoreHorizontal, Plus} from "lucide-react";
import {toast} from "sonner";
import {IconButton} from "@/components/patterns/IconButton";
import {WindowSpacer} from "@/components/shared/list";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {TableBody, TableCell, TableRow} from "@/components/ui/table";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {useRecordWindow, type RecordWindow} from "@/hooks/useRecordWindow";
import {ARTICLES_DATA_COLUMN_DEFS, formatArticleListCell} from "@/lib/articlesListDisplay";
import {t} from "@/lib/copy";
import {doiUrl} from "@/lib/doi";
import type {RecordSourceOf} from "@/hooks/screening/useRecordSource";
import {TABLE_CELL_CLASS} from "@/lib/table-constants";
import {fetchArticlePdfSignedUrl} from "@/services/articlesService";
import type {ArticleExtras, LibraryArticle} from "@/lib/libraryArticle";
import {ARTICLE_COLUMN_CLASS} from "./articleColumnClasses";
import {ArticleRowMenu, type ArticleRowActions} from "./ArticleRowMenu";
import {ArticleScreeningChip} from "./ArticleScreeningChip";

// Pixel heights the window estimates with; a row is measured once mounted.
const ROW_HEIGHT = 37;
const HEADER_HEIGHT = 48;

interface ArticlesTableRowsProps {
    articles: LibraryArticle[];
    /** The element that scrolls the rows: the window follows its viewport. */
    scroller: HTMLElement | null;
    projectId: string;
    visibleColumns: Record<string, boolean>;
    getColumnStyle: (columnId: string) => CSSProperties;
    selectedIds: ReadonlySet<string>;
    /** Articles with a main PDF; null while unknown (loading or failed). */
    mainFileIds: ReadonlySet<string> | null;
    /** The columns beside the list's own, by article, as far as they are read. */
    extras: ReadonlyMap<string, ArticleExtras> | undefined;
    sourceOf: RecordSourceOf;
    actions: ArticleRowActions;
}

export function ArticlesTableRows({articles, scroller, selectedIds, mainFileIds, extras, sourceOf, ...row}: ArticlesTableRowsProps) {
    const rowWindow = useRecordWindow({
        count: articles.length,
        scroller,
        rowHeight: ROW_HEIGHT,
        headerHeight: HEADER_HEIGHT,
        itemKey: (index) => articles[index].id,
    });
    const mounted = rowWindow.indexes ?? articles.map((_, index) => index);
    return (
        <TableBody>
            <WindowSpacer height={rowWindow.before} as="tr"/>
            {mounted.map((index) => {
                const article = articles[index];
                return (
                    <Fragment key={article.id}>
                        {rowWindow.gap?.index === index && <WindowSpacer height={rowWindow.gap.height} as="tr"/>}
                        <ArticlesTableRow
                            {...row}
                            article={article}
                            source={sourceOf(article.id, article.ingestion_source)}
                            index={index}
                            measureElement={rowWindow.measureElement}
                            focusProps={rowWindow.rowFocusProps(index)}
                            selected={selectedIds.has(article.id)}
                            extras={extras?.get(article.id)}
                            mainFile={mainFileIds ? mainFileIds.has(article.id) : null}
                        />
                    </Fragment>
                );
            })}
            <WindowSpacer height={rowWindow.after} as="tr"/>
        </TableBody>
    );
}

interface ArticlesTableRowProps extends Pick<ArticlesTableRowsProps, 'projectId' | 'visibleColumns' | 'getColumnStyle' | 'actions'> {
    article: LibraryArticle;
    source: string;
    index: number;
    measureElement: RecordWindow['measureElement'];
    focusProps: ReturnType<RecordWindow['rowFocusProps']>;
    selected: boolean;
    mainFile: boolean | null;
    extras: ArticleExtras | undefined;
}

/** A value that is not read yet, or could not be: a dash would say the article has none. */
function UnreadCell() {
    return <span className="text-[12px] text-muted-foreground">…</span>;
}

function ArticlesTableRow({
    article,
    source,
    index,
    measureElement,
    focusProps,
    selected,
    mainFile,
    extras,
    projectId,
    visibleColumns,
    getColumnStyle,
    actions,
}: ArticlesTableRowProps) {
    return (
        <TableRow
            ref={measureElement}
            {...focusProps}
            data-index={index}
            aria-rowindex={index + 2}
            className="border-b border-border/40 hover:bg-muted/50 transition-colors duration-75 group h-8"
        >
            {/* Checkbox */}
            <TableCell className={TABLE_CELL_CLASS}>
                <Checkbox
                    checked={selected}
                    onCheckedChange={(checked) => actions.onSelect(article.id, checked as boolean)}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={t('articles', 'listSelectArticle').replace('{{title}}', article.title ?? t('articles', 'listArticle'))}
                />
            </TableCell>

            {/* Title */}
            <TableCell
                className={`${TABLE_CELL_CLASS} relative font-medium`}
                style={getColumnStyle('title')}
            >
                {/* Stretched over the cell by its ::after, so the whole cell stays
                    the click target (as the td's onClick was) and the keyboard can reach it. */}
                <button
                    type="button"
                    onClick={() => actions.onOpen(article.id)}
                    className="block w-full min-w-0 rounded-sm text-left after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <span
                        className="line-clamp-1 break-all text-[13px] leading-tight text-foreground font-medium group-hover:text-primary transition-colors">
                        {article.title ?? t('articles', 'listUntitled')}
                    </span>
                </button>
            </TableCell>

            {/* PDF */}
            {visibleColumns.pdf === true && (
                <TableCell className={TABLE_CELL_CLASS}
                           style={getColumnStyle('pdf')}>
                    <div className="flex items-center gap-1 min-w-0">
                    {mainFile === null || (!mainFile && !actions.canAttach) ? (
                        <span className="text-[12px] text-muted-foreground">–</span>
                    ) : mainFile ? (
                        <Tooltip>
                        <TooltipTrigger asChild>
                        <button
                            type="button"
                            className="inline-flex items-center justify-center px-1.5 py-0.5 rounded bg-success/10 text-success text-[10px] font-bold uppercase tracking-tight hover:bg-success/20 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={async (e) => {
                                e.stopPropagation();
                                const result = await fetchArticlePdfSignedUrl(article.id);
                                if (!result.ok) {
                                    toast.error(t('articles', 'listErrorAccessingPdf'));
                                    return;
                                }
                                if (result.data === null) {
                                    toast.error(t('articles', 'listPdfNotFound'));
                                    return;
                                }
                                window.open(result.data, "_blank");
                            }}
                        >
                            PDF
                        </button>
                        </TooltipTrigger>
                        <TooltipContent>{t('articles', 'listOpenPdf')}</TooltipContent>
                        </Tooltip>
                    ) : (
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                                e.stopPropagation();
                                actions.onUpload(article.id);
                            }}
                            className="font-medium text-muted-foreground hover:text-foreground transition-colors shrink-0"
                        >
                            <Plus className="h-2.5 w-2.5 mr-0.5"/>
                            {t('articles', 'listAddPdf')}
                        </Button>
                    )}
                    </div>
                </TableCell>
            )}

            {/* Source */}
            {visibleColumns.source === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.source}`}
                           style={getColumnStyle('source')}>
                    <div className="flex items-center gap-1 contain-inline-size">
                        <Badge variant="outline" className="h-4 min-w-0 px-1 text-[10px]">
                            <span className="truncate" title={source}>{source}</span>
                        </Badge>
                        {article.sync_state && article.sync_state !== "active" && (
                            <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                                {article.sync_state}
                            </Badge>
                        )}
                    </div>
                </TableCell>
            )}

            {/* Authors */}
            {visibleColumns.authors === true && (
                <TableCell
                    className={`${TABLE_CELL_CLASS} text-[13px] text-muted-foreground font-medium ${ARTICLE_COLUMN_CLASS.authors}`}
                    style={getColumnStyle('authors')}>
                    <Tooltip>
                            <TooltipTrigger asChild>
                                <div className="truncate max-w-[120px]">
                                    {(() => {
                                        const part = article.authors?.slice(0, 2).join(", ") ?? "";
                                        const suffix = (article.authors?.length || 0) > 2 ? " et al." : "";
                                        return (part + suffix).trim() || "\u2013";
                                    })()}
                                </div>
                            </TooltipTrigger>
                            <TooltipContent>
                                <div className="max-w-xs p-1">
                                    <p className="font-semibold text-xs mb-1">{t('articles', 'listAuthorsLabel')}</p>
                                    <p className="text-[11px] leading-relaxed">{article.authors?.join(", ") ?? '\u2013'}</p>
                                </div>
                            </TooltipContent>
                        </Tooltip>
                </TableCell>
            )}

            {/* Journal */}
            {visibleColumns.journal === true && (
                <TableCell
                    className={`${TABLE_CELL_CLASS} text-[13px] text-muted-foreground italic ${ARTICLE_COLUMN_CLASS.journal}`}
                    style={getColumnStyle('journal')}>
                    <span className="line-clamp-2 leading-tight" title={article.journal_title ?? ''}>
                        {article.journal_title || "\u2013"}
                    </span>
                </TableCell>
            )}

            {/* Year */}
            {visibleColumns.year === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.year}`}
                           style={getColumnStyle('year')}>
                    {article.publication_year ? (
                        <span
                            className="text-xs font-semibold px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                            {article.publication_year}
                        </span>
                    ) : (
                        <span className="text-[12px] text-muted-foreground">–</span>
                    )}
                </TableCell>
            )}

            {visibleColumns.screening === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.screening}`}
                           style={getColumnStyle('screening')}>
                    <ArticleScreeningChip projectId={projectId} articleId={article.id}/>
                </TableCell>
            )}

            {/* Keywords */}
            {visibleColumns.keywords === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.keywords}`}
                           style={getColumnStyle('keywords')}>
                    {article.keywords && article.keywords.length > 0 ? (
                        // Contained, or the text of a chip on one line would widen the column.
                        <div className="flex items-center gap-1 contain-inline-size">
                            {article.keywords.slice(0, 1).map((keyword, idx) => (
                                <Badge key={idx} variant="outline"
                                       className="min-w-0 text-[10px] h-4.5 px-1 font-medium bg-transparent border-border/60">
                                    <span className="truncate" title={keyword ?? undefined}>{keyword ?? '\u2013'}</span>
                                </Badge>
                            ))}
                            {article.keywords.length > 1 && (
                                <Badge variant="outline"
                                       className="shrink-0 text-[10px] h-4.5 px-1 font-medium bg-transparent border-border/60">
                                    +{article.keywords.length - 1}
                                </Badge>
                            )}
                        </div>
                    ) : (
                        <span className="text-[12px] text-muted-foreground">–</span>
                    )}
                </TableCell>
            )}

            {/* DOI */}
            {visibleColumns.doi === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.doi}`}
                           style={getColumnStyle('doi')}>
                    {article.doi ? (
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <button
                                        type="button"
                                        className="max-w-full text-left text-[12px] font-medium text-primary underline-offset-2 hover:underline line-clamp-2"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            const href = doiUrl(article.doi);
                                            if (href) {
                                                window.open(href, '_blank', 'noopener,noreferrer');
                                            }
                                        }}
                                    >
                                        {article.doi.trim()}
                                    </button>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-sm">
                                    <p className="break-all text-xs">{article.doi}</p>
                                    <p className="text-[11px] text-muted-foreground mt-1">{t('articles', 'listDoiOpenHint')}</p>
                                </TooltipContent>
                            </Tooltip>
                    ) : (
                        <span className="text-[12px] text-muted-foreground">–</span>
                    )}
                </TableCell>
            )}

            {/* Abstract */}
            {visibleColumns.abstract === true && (
                <TableCell className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS.abstract}`}
                           style={getColumnStyle('abstract')}>
                    {extras?.abstract === undefined ? (
                        <UnreadCell/>
                    ) : (
                        <div className="text-[12px] text-muted-foreground line-clamp-2 leading-tight">
                            {extras.abstract || "\u2013"}
                        </div>
                    )}
                </TableCell>
            )}

            {ARTICLES_DATA_COLUMN_DEFS.map(({id}) =>
                visibleColumns[id] === true ? (
                    <TableCell
                        key={id}
                        className={`${TABLE_CELL_CLASS} ${ARTICLE_COLUMN_CLASS[id]}`}
                        style={getColumnStyle(id)}
                    >
                        {id in article || (extras && id in extras) ? (
                            <span
                                className="line-clamp-2 text-[12px] leading-tight text-muted-foreground"
                                title={formatArticleListCell({...article, ...extras}, id)}
                            >
                                {formatArticleListCell({...article, ...extras}, id)}
                            </span>
                        ) : (
                            <UnreadCell/>
                        )}
                    </TableCell>
                ) : null
            )}

            {/* Actions */}
            <TableCell className={`${TABLE_CELL_CLASS} text-right`}>
                <ArticleRowMenu
                    articleId={article.id}
                    actions={actions}
                    trigger={
                        <IconButton
                            label={t('articles', 'listRowActions')}
                            size="icon-xs"
                            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100 transition-opacity"
                            onClick={(e) => e.stopPropagation()}
                            icon={<MoreHorizontal />}
                        />
                    }
                />
            </TableCell>
        </TableRow>
    );
}
