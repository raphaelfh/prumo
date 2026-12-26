import {ChevronRight} from 'lucide-react';
import {useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode} from 'react';
import {toast} from 'sonner';

import {AiLimitWarning} from '@/components/protocol/AiContextPreview';
import {BoardDragContext, DragGrip, DropColumn} from '@/components/protocol/boardDrag';
import {CriteriaPair, criterionId, removeButtonId, type CriterionAt} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {AiMark} from '@/components/protocol/FieldNotes';
import {MoreDetails} from '@/components/protocol/MoreDetails';
import {MoveMenu, moveButtonId, QUIET_FOCUS} from '@/components/protocol/MoveMenu';
import {ProtocolViewTabs} from '@/components/protocol/ProtocolViewTabs';
import {Button} from '@/components/ui/button';
import {applyMove} from '@/hooks/protocol/applyMove';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {useTuckedColumns} from '@/hooks/protocol/useTuckedColumns';
import {t} from '@/lib/copy';
import {columnKeys, columnOf, CRITERIA_COLUMNS, type ColumnId, type CriteriaColumn, type CriterionMove} from '@/lib/protocol/criteria';
import {fieldId, fieldLabel, ownerLabel, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {cn} from '@/lib/utils';

/** What takes the focus after a move, where its cursor stands, and whether a pointer made the move. */
interface Focus {
  focusId: string;
  selection?: {start: number; end: number; direction: 'forward' | 'backward' | 'none'};
  byPointer: boolean;
}

/** After a pointer's move the view stays, and a button's tooltip stays shut (`QUIET_FOCUS`). */
function placeFocus({focusId, selection, byPointer}: Focus): void {
  const element = document.getElementById(focusId);
  if (byPointer) element?.setAttribute(QUIET_FOCUS, '');
  element?.focus({preventScroll: byPointer});
  element?.removeAttribute(QUIET_FOCUS);
  if (selection && element instanceof HTMLTextAreaElement) {
    element.setSelectionRange(selection.start, selection.end, selection.direction);
  }
}

/** Where a move by pointer leaves the focus: the row now in the moved one's place, else the side's Add. */
function inItsPlace({from, source}: CriterionMove, taken: number): Focus {
  const next = source[taken];
  const focusId =
    next === undefined ? fieldId(from) : next.trim() ? moveButtonId(from, taken) : removeButtonId(from, taken);
  return {focusId, byPointer: true};
}

/** What of a row can hold the focus: the criterion's text box and its two buttons. */
const ROW_CONTROLS = [criterionId, moveButtonId, removeButtonId];

/**
 * The rows of both lists are renumbered by a move. Focus on a criterion's row stays with the criterion,
 * where it is afterwards: typed text, or a key press, must never go to the neighbour that took its row.
 * Null when no row had the focus.
 */
function focusAfter(held: Element | null, {from, to, index}: CriterionMove, taken: number): Focus | null {
  for (const idOf of held ? ROW_CONTROLS : []) {
    const rowIn = (key: ProtocolFieldKey) => {
      const prefix = idOf(key, 0).slice(0, -1);
      return held?.id.startsWith(prefix) ? Number(held.id.slice(prefix.length)) : NaN;
    };
    const source = rowIn(from);
    const target = rowIn(to);
    let focusId: string;
    if (source === taken) focusId = idOf(to, index);
    else if (!Number.isNaN(source)) focusId = idOf(from, source > taken ? source - 1 : source);
    else if (!Number.isNaN(target)) focusId = idOf(to, target >= index ? target + 1 : target);
    else continue;
    if (!(held instanceof HTMLTextAreaElement)) return {focusId, byPointer: true};
    const selection = {start: held.selectionStart, end: held.selectionEnd, direction: held.selectionDirection};
    return {focusId, selection, byPointer: true};
  }
  return null;
}

/** An element's description, read here and edited in the document. */
function Description({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const {value, aiDraft} = useProtocolField<string>(doc, fieldKey);
  return (
    <div className="space-y-0.5">
      {aiDraft && <AiMark id={fieldId(fieldKey)} />}
      <p className="min-h-10 whitespace-pre-wrap break-words text-[13px] text-muted-foreground">
        {value.trim() || t('protocolBoard', 'notDescribed')}
      </p>
    </div>
  );
}

/** One element, or the general criteria: its own component, so that a keystroke stays in its column. */
function Column({
  doc,
  column,
  row,
  holds,
}: {
  doc: ProtocolDocumentApi;
  column: CriteriaColumn;
  holds: Pick<ComponentProps<typeof DropColumn>, 'onFocus'>;
  row: (at: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) => ReactNode;
}) {
  const headingId = useId();
  return (
    <DropColumn
      id={column.id}
      aria-labelledby={headingId}
      {...holds}
      // Two rows shared by all columns: a name that wraps moves every column's lists down with it.
      className="row-span-2 grid snap-start grid-rows-subgrid content-start gap-y-3 border-l border-border/40 py-3 pl-4 pr-3 first:border-l-0"
    >
      <h2 id={headingId} className="flex">
        <ElementLabel slot={column.slot} label={ownerLabel(column.inclusion, doc.ledger.read.labels)} />
      </h2>
      <div className="min-w-0 space-y-3">
        {column.description && <Description doc={doc} fieldKey={column.description} />}
        <CriteriaPair doc={doc} includeKey={column.inclusion} excludeKey={column.exclusion} boardRow={row} />
      </div>
    </DropColumn>
  );
}

/**
 * The criteria by element, one column each, over the same form as the document: what is typed in either
 * is in both. The columns keep a readable width and the pane, never the page, scrolls sideways.
 */
export function ProtocolBoard({doc}: {doc: ProtocolDocumentApi}) {
  const {can_edit: canEdit, labels, preview} = doc.ledger.read;
  // "More details": closed, the empty waiting columns are not drawn. A focused column stays drawn.
  const {tucked, anyWaits, retuck, holds} = useTuckedColumns(doc.ledger.read, () => doc.form.getValues(), () => false);
  const [open, setOpen] = useState(false);
  // Memoized by hand: a new list each render would redraw every column when the focus moves.
  const columns = useMemo(() => CRITERIA_COLUMNS.filter((column) => open || !tucked.has(column.id)), [open, tucked]);
  // What the closed toggle counts: a column filled by another save stays behind it.
  const behind = open ? [] : CRITERIA_COLUMNS.filter((column) => tucked.has(column.id)).map(columnKeys);
  const paneId = useId();
  const toggle = () => {
    if (open) retuck();
    setOpen(!open);
  };
  // The focus to place once the rows are drawn again: after a drop or an Undo (the menu places its own).
  const [pending, setPending] = useState<Focus | null>(null);
  useEffect(() => {
    if (!pending) return;
    const frame = requestAnimationFrame(() => placeFocus(pending));
    return () => cancelAnimationFrame(frame);
  }, [pending]);

  // The toast is the one voice of a move. A new one each time, so the same words are said again.
  const toasts = useRef(0);
  const shown = useRef<string | null>(null);
  const say = (message: string, action?: {label: string; onClick: (event: {detail: number}) => void}) => {
    if (shown.current) toast.dismiss(shown.current);
    shown.current = `protocol-move-${(toasts.current += 1)}`;
    toast.success(message, {id: shown.current, duration: 8000, ...(action ? {action} : {})});
  };
  // Over another view there is nothing an Undo could show.
  useEffect(
    () => () => {
      if (shown.current) toast.dismiss(shown.current);
    },
    [],
  );
  const said = (key: 'moved' | 'movedBack', {text, to}: CriterionMove) =>
    fillCopy(t('protocolBoard', key), {text, label: fieldLabel(to, labels)});
  const gone = (text: string, from: ProtocolFieldKey) =>
    void toast.info(fillCopy(t('protocolBoard', 'gone'), {text, label: fieldLabel(from, labels)}));

  /** The one write of a move; null, and a word why, when nothing moved. */
  const move = (from: ProtocolFieldKey, index: number, to: ColumnId, at?: number): CriterionMove | null => {
    const result = applyMove(doc, from, index, to, at);
    if (!result) return null;
    if ('already' in result) {
      toast.info(fillCopy(t('protocolBoard', 'alreadyThere'), {text: result.text, label: fieldLabel(result.already, labels)}));
      return null;
    }
    return result;
  };

  /** Back to the list and the place it left, unless it was changed or removed since. */
  const undo = ({text, from, to}: CriterionMove, at: number, byKeyboard: boolean) => {
    const now = (readValue(doc.form.getValues(), to) as string[]).findIndex((item) => item.trim() === text);
    const home = columnOf(from);
    if (now < 0 || !home) return gone(text, to);
    // The column it left may have been closed away since.
    if (tucked.has(home.id)) setOpen(true);
    const back = move(to, now, home.id, at);
    if (!back) return;
    say(said('movedBack', back));
    setPending({focusId: moveButtonId(back.to, back.index), byPointer: !byKeyboard});
  };
  // The toast outlives the render that made it: its Undo must see the page as it is when pressed.
  const latestUndo = useRef(undo);
  useEffect(() => {
    latestUndo.current = undo;
  });

  /** A move by menu or drop, offered back. */
  const moveAndOffer = (from: ProtocolFieldKey, index: number, to: ColumnId): CriterionMove | null => {
    const moved = move(from, index, to);
    if (moved) {
      say(said('moved', moved), {
        label: t('protocolBoard', 'undo'),
        onClick: (event) => latestUndo.current(moved, index, event.detail === 0),
      });
    }
    return moved;
  };

  const drop = (from: ProtocolFieldKey, index: number, to: ColumnId, text: string) => {
    // The list may have changed since the criterion was picked up: it is found by its text.
    const list = readValue(doc.form.getValues(), from) as string[];
    const carried = (item: string | undefined) => item?.trim() === text.trim();
    const at = carried(list[index]) ? index : list.findIndex(carried);
    if (at < 0) return gone(text.trim(), from);
    // Read before the move renumbers the rows.
    const held = document.activeElement;
    const moved = moveAndOffer(from, at, to);
    if (!moved) return;
    const focus = focusAfter(held, moved, at) ?? (!held || held === document.body ? inItsPlace(moved, at) : null);
    if (focus) setPending(focus);
  };

  const row = (at: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) => {
    const {fieldKey, index, text, name} = at;
    if (!canEdit) return field(null);
    return (
      <div className="has-[[data-dragging]]:opacity-40">
        {field(
          <>
            <DragGrip at={at} />
            <div className="absolute right-7 top-1 flex [@media(pointer:coarse)]:right-12 [@media(pointer:coarse)]:top-0">
              <MoveMenu
                doc={doc}
                from={fieldKey}
                index={index}
                name={name}
                columns={columns}
                disabled={!text.trim()}
                onMove={(to, byPointer) => {
                  const moved = moveAndOffer(fieldKey, index, to);
                  if (!moved) return null;
                  // A pointer is working down a column and stays there; a keyboard goes with the criterion.
                  const focus = byPointer
                    ? inItsPlace(moved, index)
                    : {focusId: moveButtonId(moved.to, moved.index), byPointer: false};
                  return () => placeFocus(focus);
                }}
              />
            </div>
          </>,
        )}
      </div>
    );
  };

  return (
    <div className="@container/board flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/40 px-4 py-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold text-foreground">{t('protocol', 'sectionQuestion')}</h2>
        {anyWaits && (
          <Button variant="ghost" size="sm" className="text-muted-foreground" aria-expanded={open} aria-controls={paneId} onClick={toggle}>
            <ChevronRight aria-hidden="true" strokeWidth={1.5} className={cn('h-4 w-4 transition-transform', open && 'rotate-90')} />
            <MoreDetails doc={doc} blocks={behind} />
          </Button>
        )}
        <ProtocolViewTabs />
      </div>
      <div className="px-4 pt-3 empty:hidden">
        <AiLimitWarning preview={preview} />
      </div>
      <BoardDragContext onMove={drop}>
        <div
          id={paneId}
          role="region"
          data-board-pane
          tabIndex={0}
          aria-label={t('protocolBoard', 'boardLabel')}
          // Snapping would fight the pane's scrolling under a carried criterion.
          className="relative min-h-0 flex-1 snap-x snap-proximity overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring has-[[data-dragging]]:snap-none @[42rem]/board:snap-none"
        >
          <div className="grid min-h-full grid-flow-col grid-rows-[auto_1fr] auto-cols-[min(18rem,82%)] px-1 @[42rem]/board:auto-cols-[minmax(17rem,1fr)]">
            {columns.map((column) => (
              <Column key={column.id} doc={doc} column={column} row={row} holds={holds(column.id)} />
            ))}
          </div>
        </div>
      </BoardDragContext>
    </div>
  );
}
