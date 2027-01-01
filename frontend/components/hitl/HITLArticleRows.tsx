/**
 * The rows of the article list, as table rows or as cards. Above the windowing
 * threshold only those near the viewport mount (`useRecordWindow`);
 * aria-rowindex keeps the place of each in the whole list.
 */
import {Fragment} from 'react';
import {Calendar, Edit, Eye, PlayCircle, User} from 'lucide-react';

import {BatchRowStatus} from '@/components/extraction/batch/BatchRowStatus';
import {IconButton} from '@/components/patterns/IconButton';
import {ListRowCard, WindowSpacer} from '@/components/shared/list';
import {Checkbox} from '@/components/ui/checkbox';
import {TableBody, TableCell, TableRow} from '@/components/ui/table';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import type {ArticleStanding} from '@/hooks/hitl/useArticleStatuses';
import {useRecordWindow, type RecordWindow} from '@/hooks/useRecordWindow';
import type {ReviewKind} from '@/lib/comparison/permissions';
import {t} from '@/lib/copy';
import type {ArticleStatus} from '@/lib/hitl/articleStatus';
import type {NextStep} from '@/lib/runs/reviewerExpectation';
import {TABLE_CELL_CLASS} from '@/lib/table-constants';
import type {ArticleListItem} from '@/services/articlesService';
import {ArticleStatusMark} from './ArticleStatusMark';
import {COLUMN_CLASS, type ColumnStyle} from './articleColumns';

// Pixel heights the window estimates with; a row or card is measured once mounted.
const ROW_HEIGHT = 37;
const HEADER_HEIGHT = 48;
const CARD_HEIGHT = 78;

interface ArticleRowsProps {
  kind: ReviewKind;
  articles: ArticleListItem[];
  /** The element that scrolls the rows: the window follows its viewport. */
  scroller: HTMLElement | null;
  standingOf: (articleId: string) => ArticleStanding;
  batchStatus: ReadonlyMap<string, 'queued' | 'running'>;
  /** False for somebody who may only look: the action opens, it never says "Start". */
  canAnswer: boolean;
  /** What comes after the reader's own part; null while the team is read. */
  next: NextStep | null;
  isSelected: (articleId: string) => boolean;
  onToggle: (articleId: string) => void;
  onOpen: (articleId: string) => void;
}

const titleOf = (article: ArticleListItem): string => article.title ?? t('qa', 'untitledArticle');

function useArticleWindow(articles: ArticleListItem[], scroller: HTMLElement | null, rowHeight: number, headerHeight: number) {
  const rowWindow = useRecordWindow({
    count: articles.length,
    scroller,
    rowHeight,
    headerHeight,
    itemKey: (index) => articles[index].id,
  });
  return {rowWindow, mounted: rowWindow.indexes ?? articles.map((_, index) => index)};
}

/** What opening the article means for the reader: begin, go on, or look. */
function RowAction({status, canAnswer, onOpen, testId}: {
  status: ArticleStatus;
  canAnswer: boolean;
  onOpen: () => void;
  testId: string;
}) {
  const own = canAnswer ? status : 'published';
  const [label, icon] = own === 'todo'
    ? [t('extraction', 'tableStart'), <PlayCircle key="start" />]
    : own === 'in_progress'
      ? [t('extraction', 'tableContinue'), <Edit key="continue" />]
      : [t('extraction', 'tableView'), <Eye key="view" />];
  return (
    <IconButton
      onClick={onOpen}
      variant="outline"
      label={label}
      // relative z-10: above the row's stretched open control.
      className={`relative z-10 shadow-none ${
        own === 'in_progress'
          ? 'border-info/30 bg-info/10 text-info hover:bg-info/20'
          : 'border-border/60 bg-background'
      }`}
      data-testid={testId}
      icon={icon}
    />
  );
}

export function HITLArticleTableRows({
  articles, scroller, getColumnStyle, standingOf, batchStatus, isSelected, ...row
}: ArticleRowsProps & {getColumnStyle: ColumnStyle}) {
  const {rowWindow, mounted} = useArticleWindow(articles, scroller, ROW_HEIGHT, HEADER_HEIGHT);
  return (
    <TableBody>
      <WindowSpacer height={rowWindow.before} as="tr" />
      {mounted.map((index) => {
        const article = articles[index];
        return (
          <Fragment key={article.id}>
            {rowWindow.gap?.index === index && <WindowSpacer height={rowWindow.gap.height} as="tr" />}
            <ArticleTableRow
              {...row}
              article={article}
              index={index}
              measureElement={rowWindow.measureElement}
              focusProps={rowWindow.rowFocusProps(index)}
              getColumnStyle={getColumnStyle}
              standing={standingOf(article.id)}
              batch={batchStatus.get(article.id)}
              selected={isSelected(article.id)}
            />
          </Fragment>
        );
      })}
      <WindowSpacer height={rowWindow.after} as="tr" />
    </TableBody>
  );
}

interface ArticleTableRowProps extends Pick<ArticleRowsProps, 'kind' | 'canAnswer' | 'next' | 'onToggle' | 'onOpen'> {
  article: ArticleListItem;
  index: number;
  measureElement: RecordWindow['measureElement'];
  focusProps: ReturnType<RecordWindow['rowFocusProps']>;
  getColumnStyle: ColumnStyle;
  standing: ArticleStanding;
  batch: 'queued' | 'running' | undefined;
  selected: boolean;
}

function ArticleTableRow({
  kind, canAnswer, next, onToggle, onOpen, article, index, measureElement, focusProps, getColumnStyle, standing, batch, selected,
}: ArticleTableRowProps) {
  const title = titleOf(article);
  const open = () => onOpen(article.id);
  return (
    <TableRow
      ref={measureElement}
      {...focusProps}
      data-index={index}
      aria-rowindex={index + 2}
      data-testid={`hitl-${kind}-row-${article.id}`}
      className="relative border-b border-border/40 hover:bg-muted/50 transition-colors duration-75 group h-8"
    >
      <TableCell className={`w-[40px] ${TABLE_CELL_CLASS}`}>
        <Checkbox
          className="relative z-10"
          checked={selected}
          onCheckedChange={() => onToggle(article.id)}
          aria-label={t('extraction', 'tableSelectArticleAria').replace('{{title}}', title)}
        />
      </TableCell>
      <TableCell className={`${TABLE_CELL_CLASS} font-medium text-[13px]`} style={getColumnStyle('title')}>
        {/* The row is not a control (it holds the checkbox and action button);
            this button is, stretched over the row by its ::after. */}
        <button
          type="button"
          onClick={open}
          aria-label={t(kind === 'quality_assessment' ? 'qa' : 'extraction', 'tableOpenRowAria').replace('{{title}}', title)}
          className="line-clamp-1 w-full text-left leading-tight text-foreground font-medium focus-visible:outline-hidden after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          {title}
        </button>
      </TableCell>
      <TableCell
        className={`${COLUMN_CLASS.authors} ${TABLE_CELL_CLASS} text-[12px] text-muted-foreground`}
        style={getColumnStyle('authors')}
      >
        {article.authors && article.authors.length > 0 ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="relative z-10 flex items-center gap-1 cursor-help">
                <User className="h-3 w-3 text-muted-foreground shrink-0" />
                <span className="truncate block min-w-0">
                  {article.authors[0]}
                  {article.authors.length > 1 && ` +${article.authors.length - 1}`}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              <p className="text-xs">{article.authors.join(', ')}</p>
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className={`${COLUMN_CLASS.year} ${TABLE_CELL_CLASS} text-[12px]`} style={getColumnStyle('year')}>
        <div className="flex items-center gap-1">
          <Calendar className="h-3 w-3 text-muted-foreground" />
          {article.publication_year ?? '—'}
        </div>
      </TableCell>
      <TableCell className={TABLE_CELL_CLASS} style={getColumnStyle('status')}>
        <div className="flex items-center gap-1.5">
          <ArticleStatusMark {...standing} next={next} />
          <BatchRowStatus status={batch} />
        </div>
      </TableCell>
      <TableCell className={`${TABLE_CELL_CLASS} text-center`} style={getColumnStyle('actions')}>
        <RowAction status={standing.status} canAnswer={canAnswer} onOpen={open} testId={`hitl-${kind}-row-action-${article.id}`} />
      </TableCell>
    </TableRow>
  );
}

export function HITLArticleCards({
  kind, articles, scroller, standingOf, batchStatus, canAnswer, next, isSelected, onToggle, onOpen,
}: ArticleRowsProps) {
  const {rowWindow, mounted} = useArticleWindow(articles, scroller, CARD_HEIGHT, 0);
  return (
    <>
      <WindowSpacer height={rowWindow.before} as="div" />
      {mounted.map((index) => {
        const article = articles[index];
        const title = titleOf(article);
        const standing = standingOf(article.id);
        return (
          <Fragment key={article.id}>
            {rowWindow.gap?.index === index && <WindowSpacer height={rowWindow.gap.height} as="div" />}
            <div ref={rowWindow.measureElement} data-index={index} {...rowWindow.rowFocusProps(index)}>
              <ListRowCard
                leading={
                  <Checkbox
                    checked={isSelected(article.id)}
                    onCheckedChange={() => onToggle(article.id)}
                    aria-label={t('extraction', 'tableSelectArticleAria').replace('{{title}}', title)}
                  />
                }
                title={title}
                subtitle={article.authors?.slice(0, 2).join(', ') || undefined}
                meta={
                  <>
                    {article.publication_year != null && <span>{article.publication_year}</span>}
                    <ArticleStatusMark {...standing} next={next} />
                    <BatchRowStatus status={batchStatus.get(article.id)} />
                  </>
                }
                primaryAction={
                  <RowAction
                    status={standing.status}
                    canAnswer={canAnswer}
                    onOpen={() => onOpen(article.id)}
                    testId={`hitl-${kind}-row-action-${article.id}`}
                  />
                }
                onClick={() => onOpen(article.id)}
              />
            </div>
          </Fragment>
        );
      })}
      <WindowSpacer height={rowWindow.after} as="div" />
    </>
  );
}
