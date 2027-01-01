/**
 * The rows of the list of a phase and of To resolve: a table, and a card per record on a phone. The list is
 * one tab stop: arrows and J / K move, Enter opens, Space or `x` checks; the head says how many are checked. Coming
 * back from a record gives its row the focus, where it stood, or the row that took its place. Above 100 rows only a window of them mounts. A list in groups has a heading over the
 * first row of each. Also the line both lists show
 * while an answer is not saved, or when one was refused.
 */
import {useEffect, useRef, useState, type KeyboardEvent, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';

import {WindowSpacer} from '@/components/shared/list';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useIsNarrow} from '@/hooks/use-mobile';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useAnswerQueue, useNewRefusal} from '@/hooks/screening/useAnswerQueue';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {useRecordWindow} from '@/hooks/useRecordWindow';
import {t} from '@/lib/copy';
import {TABLE_CELL_CLASS} from '@/lib/table-constants';
import {cn} from '@/lib/utils';
import type {ScreeningPhase, ScreeningRecordRow} from '@/services/screeningService';

import {RecordBulkBar} from '../RecordBulkBar';
import {forgetRow, leftRow, listKey, putAt, rememberRow} from './listMemory';

const HEAD_CLASS = cn(TABLE_CELL_CLASS, 'h-8 text-[11px] font-medium uppercase tracking-wider text-muted-foreground first:pl-4 last:pr-4');
const CELL_CLASS = cn(TABLE_CELL_CLASS, 'py-1.5 text-[13px] first:pl-4 last:pr-4');
// A box shows where one may want it: under the pointer, with the focus in its row, and on all once one is checked.
// A block: the line it would stand on is higher with a check in it, and the row with it.
const BOX_CLASS =
  'relative z-10 block h-3.5 w-3.5 rounded-sm opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:after:-inset-4';
const OPEN_CLASS =
  'block w-full min-w-0 rounded-sm text-left text-foreground after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';
// What the window estimates with; a mounted row is measured.
const ROW_HEIGHT = 48;
const HEADER_HEIGHT = 32;
const CARD_HEIGHT = 80;
const SCROLL_REST_MS = 150;

/**
 * Opens a record with a history step, so that the browser's Back returns to the list. To resolve holds both phases,
 * so its address says which one the row is of. The list of a phase keeps what it shows, so that Back returns to it.
 * `rows` is the list as it stands.
 */
export function useOpenRecord(projectId: string, list: ScreeningPhase | 'second_look') {
  const [searchParams] = useSearchParams();
  const go = useScreeningGo();
  return (row: ScreeningRecordRow, rows: readonly ScreeningRecordRow[], options?: {replace: boolean}) => {
    rememberRow(listKey(projectId, list), row, rows);
    const place: Record<string, string> = {article: row.article_id};
    if (list === 'second_look') {
      if (row.phase === 'full_text') place.phase = row.phase;
    } else {
      for (const name of ['show', 'pdf']) {
        const value = searchParams.get(name);
        if (value) place[name] = value;
      }
    }
    go(list, place, options);
  };
}

interface UnsavedLineProps {
  projectId: string;
  /** Only this phase: where the screen itself shows what became of the answers of its own. */
  only?: ScreeningPhase;
  className?: string;
}

/** The answer of each phase that is not saved, or was refused, one line per phase. */
export function UnsavedLine({only, ...props}: UnsavedLineProps) {
  return (
    <>
      {only !== 'full_text' && <PhaseLine phase="title_abstract" {...props} />}
      {only !== 'title_abstract' && <PhaseLine phase="full_text" {...props} />}
    </>
  );
}

/** "Full text, not saved: Barros 2022." Retry opens the record, where it can be sent again. `Announcer` reads it out. */
function PhaseLine({projectId, phase, className}: Omit<UnsavedLineProps, 'only'> & {phase: ScreeningPhase}) {
  const {state} = useAnswerQueue(projectId, phase);
  const refusal = useNewRefusal(state);
  const go = useScreeningGo();
  const {failed} = state;
  if (!failed) return refusal && <p className={cn('shrink-0 text-[13px] text-foreground', className)}>{refusal}</p>;
  // A queue answer comes back in the queue; a change or a ruling on its own record.
  const open = () => go(phase, failed.kind === 'answer' ? {read: '1'} : {article: failed.record.articleId});
  return (
    <p className={cn('flex shrink-0 items-center gap-2 text-[13px] text-foreground', className)}>
      {t('screeningLists', 'notSaved')
        .replace('{{phase}}', phase === 'full_text' ? t('screeningLists', 'fullText') : t('navigation', 'tabTitleAbstract'))
        .replace('{{record}}', () => failed.record.name)}
      <Button type="button" size="xs" variant="outline" onClick={open}>
        {t('screeningLists', 'retry')}
      </Button>
    </p>
  );
}

export interface RecordColumn {
  header: string;
  /** Width, and the container width under which the column goes. */
  className?: string;
  cell: (row: ScreeningRecordRow) => ReactNode;
}

export interface Checks {
  /** Article ids. */
  ids: ReadonlySet<string>;
  onChange: (ids: ReadonlySet<string>) => void;
  canCompare: boolean;
}

interface RecordRowsProps {
  /** Which list of which project: what Back returns to. */
  memory: string;
  rows: ScreeningRecordRow[];
  /** What stands over a row, by its assignment id: the name of the group it begins. */
  headings?: ReadonlyMap<string, string>;
  /** Under the title in the table. */
  subtitle: (row: ScreeningRecordRow) => ReactNode;
  /** The columns after Record. */
  columns: RecordColumn[];
  /** A phone's card: under the title, and at its right. */
  card: (row: ScreeningRecordRow) => {body: ReactNode; aside?: ReactNode};
  /** Not on a phone, whose cards have no boxes. */
  checks?: Checks;
  onOpen: (row: ScreeningRecordRow) => void;
  /** Told the assignment ids in sight, once a scroll rests. Keep it stable. */
  onSeen?: (ids: readonly string[]) => void;
}

/** What the list draws, one under the other: the headings, and the rows with their place among the rows. */
type Item = {is: 'heading'; text: string} | {is: 'row'; row: ScreeningRecordRow; index: number};

const NO_HEADINGS: ReadonlyMap<string, string> = new Map();
const HEADING_CLASS = 'text-[13px] font-semibold text-foreground';

export function RecordRows({memory, rows, headings = NO_HEADINGS, subtitle, columns, card, checks: given, onOpen, onSeen}: RecordRowsProps) {
  const isNarrow = useIsNarrow();
  const checks = isNarrow ? undefined : given;
  // State, not a ref: the row window reads the scroller during render.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [left] = useState(() => leftRow(memory));
  const [returned] = useState(() => left?.ids.find((id) => rows.some((row) => row.assignment_id === id)) ?? null);
  const [cursor, setCursor] = useState(returned);
  const [anchor, setAnchor] = useState<string | null>(null);
  /** The row that takes the focus once it is mounted. */
  const toFocus = useRef(returned);
  const cursorIndex = rows.findIndex((row) => row.assignment_id === cursor);
  const items: Item[] = rows.flatMap((row, index) => {
    const text = headings.get(row.assignment_id);
    const item: Item = {is: 'row', row, index};
    return text === undefined ? [item] : [{is: 'heading', text}, item];
  });
  const rowWindow = useRecordWindow({
    count: items.length,
    scroller,
    rowHeight: isNarrow ? CARD_HEIGHT : ROW_HEIGHT,
    headerHeight: isNarrow ? 0 : HEADER_HEIGHT,
    itemKey: (at) => {
      const item = items[at];
      return item.is === 'row' ? item.row.assignment_id : `heading:${item.text}`;
    },
    cursorIndex: scroller ? items.findIndex((item) => item.is === 'row' && item.index === cursorIndex) : -1,
    cursorKey: cursor,
    cursorTop: left?.top ?? null,
  });
  const isWindowed = rowWindow.indexes !== null;
  const mountedItems = rowWindow.indexes ?? items.map((_, at) => at);
  const mounted = mountedItems.flatMap((at) => {
    const item = items[at];
    return item.is === 'row' ? [item.index] : [];
  });
  // The one tab stop: the cursor row, or the first mounted one while that is not there.
  const stop = mounted.includes(cursorIndex) ? cursorIndex : mounted[0];

  useEffect(() => {
    forgetRow(memory);
  }, [memory]);

  useEffect(() => {
    const key = toFocus.current;
    if (key === null || !scroller) return;
    // Settled or removed meanwhile: it must not take the focus if it is ever back.
    if (!rows.some((row) => row.assignment_id === key)) {
      toFocus.current = null;
      return;
    }
    const target = [...scroller.querySelectorAll<HTMLElement>('[data-row-open]')].find(
      (element) => element.dataset.rowOpen === key,
    );
    if (!target) return;
    toFocus.current = null;
    const top = key === returned ? (left?.top ?? null) : null;
    if (top === null) {
      target.focus();
      return;
    }
    // Above the window's threshold the window itself puts it there.
    if (!isWindowed) putAt(target, top);
    target.focus({preventScroll: true});
  });

  const mountedKey = onSeen ? mounted.map((index) => rows[index].assignment_id).join() : '';
  useEffect(() => {
    if (!onSeen || !scroller) return;
    let rest: ReturnType<typeof setTimeout>;
    const tell = () => {
      const box = scroller.getBoundingClientRect();
      const inSight = [...scroller.querySelectorAll<HTMLElement>('[data-record-row]')].filter((element) => {
        const {top, bottom} = element.getBoundingClientRect();
        // Nothing has a size where there is no layout.
        return box.height === 0 || (bottom > box.top && top < box.bottom);
      });
      onSeen(inSight.map((element) => element.dataset.recordRow!));
    };
    const later = () => {
      clearTimeout(rest);
      rest = setTimeout(tell, SCROLL_REST_MS);
    };
    later();
    scroller.addEventListener('scroll', later, {passive: true});
    window.addEventListener('resize', later);
    return () => {
      clearTimeout(rest);
      scroller.removeEventListener('scroll', later);
      window.removeEventListener('resize', later);
    };
  }, [onSeen, scroller, mountedKey]);

  const move = (step: 1 | -1) => {
    const at = cursorIndex < 0 ? 0 : Math.min(Math.max(cursorIndex + step, 0), rows.length - 1);
    const key = rows[at]?.assignment_id ?? null;
    toFocus.current = key;
    setCursor(key);
  };

  const check = (row: ScreeningRecordRow, range: boolean) => {
    if (!checks) return;
    const next = new Set(checks.ids);
    const value = !next.has(row.article_id);
    const to = rows.indexOf(row);
    const from = range ? rows.findIndex((other) => other.article_id === anchor) : -1;
    const span = from < 0 ? [row] : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    for (const each of span) {
      if (value) next.add(each.article_id);
      else next.delete(each.article_id);
    }
    checks.onChange(next);
    setAnchor(row.article_id);
  };

  useKeyboardShortcuts({
    enabled: rows.length > 0,
    bindings: [
      {type: 'chord', key: 'j', yieldToPanel: true, handler: () => move(1)},
      {type: 'chord', key: 'k', yieldToPanel: true, handler: () => move(-1)},
      {
        type: 'chord',
        key: 'x',
        yieldToPanel: true,
        ignoreRepeat: true,
        handler: () => check(rows[Math.max(cursorIndex, 0)], false),
      },
    ],
  });

  // The arrows and Space act from a row only: elsewhere they scroll the page.
  const onKeyDown = (event: KeyboardEvent, row: ScreeningRecordRow) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === ' ' && checks) {
      event.preventDefault();
      if (!event.repeat) check(row, false);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    move(event.key === 'ArrowDown' ? 1 : -1);
  };

  const checkedShown = checks ? rows.filter((row) => checks.ids.has(row.article_id)).length : 0;

  const box = (row: ScreeningRecordRow) => (
    <Checkbox
      tabIndex={-1}
      checked={checks?.ids.has(row.article_id)}
      onClick={(event) => {
        event.stopPropagation();
        check(row, event.shiftKey);
      }}
      aria-label={t('screening', 'selectRecord').replace('{{title}}', () => row.title)}
      className={cn(BOX_CLASS, checkedShown > 0 && 'opacity-100')}
    />
  );

  const opener = (row: ScreeningRecordRow, index: number, className: string) => (
    // Stretched over the row by its ::after: the whole row opens the record.
    <button
      type="button"
      data-row-open={row.assignment_id}
      tabIndex={index === stop ? 0 : -1}
      onFocus={() => setCursor(row.assignment_id)}
      onClick={() => onOpen(row)}
      onKeyDown={(event) => onKeyDown(event, row)}
      // A button is pressed when Space is let go: here it has checked the row.
      onKeyUp={(event) => event.key === ' ' && checks && event.preventDefault()}
      className={cn(OPEN_CLASS, className)}
    >
      {row.title}
    </button>
  );

  const rowProps = (row: ScreeningRecordRow, at: number) => ({
    ref: rowWindow.measureElement,
    'data-index': at,
    'data-record-row': row.assignment_id,
    'data-cursor': row.assignment_id === cursor || undefined,
  });

  const allChecked = rows.length > 0 && checkedShown === rows.length;
  const checkAll = () => {
    if (!checks) return;
    const next = new Set(checks.ids);
    for (const row of rows) {
      if (allChecked) next.delete(row.article_id);
      else next.add(row.article_id);
    }
    checks.onChange(next);
  };

  return (
    // @container: the columns follow the list's own width, which a docked panel narrows.
    <div
      ref={setScroller}
      data-record-scroller=""
      className="@container flex min-h-0 flex-1 flex-col overflow-auto border-t border-border/40"
    >
      {isNarrow ? (
        <div role="list">
          <WindowSpacer height={rowWindow.before} as="div" />
          {mountedItems.map((at) => {
            const item = items[at];
            if (item.is === 'heading') {
              return (
                <div
                  key={item.text}
                  role="listitem"
                  ref={rowWindow.measureElement}
                  data-index={at}
                  data-row-group=""
                  className="border-b border-border/40 bg-muted/40 px-4 py-1.5"
                >
                  <h3 className={HEADING_CLASS}>{item.text}</h3>
                </div>
              );
            }
            const {row, index} = item;
            const {body, aside} = card(row);
            return (
              <div
                key={row.assignment_id}
                role="listitem"
                {...rowProps(row, at)}
                className={cn(
                  'relative flex items-start gap-3 border-b border-border/40 px-4 py-2 hover:bg-muted/50',
                  row.assignment_id === cursor && 'ring-1 ring-inset ring-ring/60',
                )}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {opener(row, index, 'line-clamp-3 text-[13px] font-medium')}
                  {body}
                </div>
                {aside}
              </div>
            );
          })}
          <WindowSpacer height={rowWindow.after} as="div" />
        </div>
      ) : (
        <Table containerClassName="overflow-visible" className="w-full table-fixed" aria-rowcount={items.length + 1}>
          <TableHeader className="sticky top-0 z-10 bg-background">
            <TableRow aria-rowindex={1} className="group/row h-8 border-b border-border/40 hover:bg-transparent">
              {checks && (
                <TableHead className={cn(HEAD_CLASS, 'w-[38px]')}>
                  <Checkbox
                    checked={allChecked ? true : checkedShown > 0 ? 'indeterminate' : false}
                    onCheckedChange={checkAll}
                    aria-label={t('extraction', 'tableSelectAll')}
                    className={cn(BOX_CLASS, checkedShown > 0 && 'opacity-100')}
                  />
                </TableHead>
              )}
              {/* In the head, whose height is fixed: checking a row moves none. */}
              <TableHead className={cn(HEAD_CLASS, 'py-0')}>
                <span className={cn(checkedShown > 0 && 'sr-only')}>{t('qa', 'summaryArticle')}</span>
                {checks && checkedShown > 0 && (
                  <>
                    {' '}
                    <span className="flex items-center gap-2 normal-case tracking-normal">
                      <RecordBulkBar rows={rows} checkedIds={checks.ids} canCompare={checks.canCompare} />
                    </span>
                  </>
                )}
              </TableHead>
              {columns.map((column) => (
                <TableHead key={column.header} className={cn(HEAD_CLASS, column.className)}>
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <WindowSpacer height={rowWindow.before} as="tr" />
            {mountedItems.map((at) => {
              const item = items[at];
              if (item.is === 'heading') {
                return (
                  <TableRow
                    key={item.text}
                    aria-rowindex={at + 2}
                    ref={rowWindow.measureElement}
                    data-index={at}
                    data-row-group=""
                    className="border-b border-border/30 bg-muted/40 hover:bg-muted/40"
                  >
                    <TableHead
                      scope="rowgroup"
                      colSpan={columns.length + (checks ? 2 : 1)}
                      className={cn(TABLE_CELL_CLASS, 'h-8 px-4 py-1.5', HEADING_CLASS)}
                    >
                      {item.text}
                    </TableHead>
                  </TableRow>
                );
              }
              const {row, index} = item;
              return (
                <TableRow
                  key={row.assignment_id}
                  aria-rowindex={at + 2}
                  {...rowProps(row, at)}
                  className={cn(
                    'group/row relative border-b border-border/30 transition-colors duration-75 hover:bg-muted/40',
                    row.assignment_id === cursor && 'ring-1 ring-inset ring-ring/60',
                  )}
                >
                  {checks && <TableCell className={cn(CELL_CLASS, 'relative z-10')}>{box(row)}</TableCell>}
                  <TableCell className={cn(CELL_CLASS, 'min-w-0')}>
                    {opener(row, index, 'line-clamp-2 font-medium')}
                    <span className="block truncate text-muted-foreground">{subtitle(row)}</span>
                  </TableCell>
                  {columns.map((column) => (
                    <TableCell key={column.header} className={cn(CELL_CLASS, column.className)}>
                      {column.cell(row)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
            <WindowSpacer height={rowWindow.after} as="tr" />
          </TableBody>
        </Table>
      )}
    </div>
  );
}
