import {useEffect, useId, useState, type ReactNode} from 'react';
import {toast} from 'sonner';

import {AiLimitWarning} from '@/components/protocol/AiContextPreview';
import {BoardDragContext, DragGrip, DropColumn} from '@/components/protocol/boardDrag';
import {CriteriaPair, criterionId, removeButtonId, type CriterionAt} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {AiMark} from '@/components/protocol/FieldNotes';
import {MoveMenu, moveButtonId} from '@/components/protocol/MoveMenu';
import {applyMove} from '@/hooks/protocol/applyMove';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {CRITERIA_COLUMNS, type ColumnId, type CriteriaColumn, type CriterionMove} from '@/lib/protocol/criteria';
import {fieldId, fieldLabel, ownerLabel, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

/** What takes the focus after a move, and where its cursor stands. Nothing when the focus stays. */
interface Focus {
  focusId?: string;
  selection?: {start: number; end: number; direction: 'forward' | 'backward' | 'none'};
}

/** What of a row can hold the focus: the criterion's text box and its two buttons. */
const ROW_CONTROLS = [criterionId, moveButtonId, removeButtonId];

/**
 * The rows of both lists are renumbered by a move. Focus on a criterion's row stays with the criterion,
 * where it is afterwards: typed text, or a key press, must never go to the neighbour that took its row.
 */
function focusAfter(held: Element | null, {from, to, index}: CriterionMove, taken: number): Focus {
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
    if (!(held instanceof HTMLTextAreaElement)) return {focusId};
    return {focusId, selection: {start: held.selectionStart, end: held.selectionEnd, direction: held.selectionDirection}};
  }
  return {};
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
}: {
  doc: ProtocolDocumentApi;
  column: CriteriaColumn;
  row: (at: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) => ReactNode;
}) {
  const headingId = useId();
  return (
    <DropColumn
      id={column.id}
      aria-labelledby={headingId}
      className="snap-start space-y-3 border-l border-border/40 py-3 pl-4 pr-3 first:border-l-0"
    >
      <h2 id={headingId} className="flex">
        <ElementLabel slot={column.slot} label={ownerLabel(column.inclusion, doc.ledger.read.labels)} />
      </h2>
      {column.description && <Description doc={doc} fieldKey={column.description} />}
      <CriteriaPair doc={doc} includeKey={column.inclusion} excludeKey={column.exclusion} boardRow={row} />
    </DropColumn>
  );
}

/**
 * The criteria by element, one column each, over the same form as the document: what is typed in either
 * is in both. The columns keep a readable width and the pane, never the page, scrolls sideways.
 */
export function ProtocolBoard({doc}: {doc: ProtocolDocumentApi}) {
  const {can_edit: canEdit, labels, preview} = doc.ledger.read;
  // What the last move said, and what takes the focus after it. A new object each time.
  const [after, setAfter] = useState<(Focus & {id: number; message: string}) | null>(null);
  useEffect(() => {
    if (!after?.focusId) return;
    const {focusId, selection} = after;
    // A frame later: the effect runs while the menu that moved is still open, and holds the focus in.
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById(focusId);
      element?.focus();
      if (selection && element instanceof HTMLTextAreaElement) {
        element.setSelectionRange(selection.start, selection.end, selection.direction);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [after]);

  /** The one move, of the menu and of a drop; each says where the focus goes. */
  const move = (from: ProtocolFieldKey, index: number, to: ColumnId, focus: (moved: CriterionMove) => Focus): boolean => {
    const result = applyMove(doc, from, index, to);
    if (!result) return false;
    if ('already' in result) {
      toast.info(fillCopy(t('protocolBoard', 'alreadyThere'), {text: result.text, label: fieldLabel(result.already, labels)}));
      return false;
    }
    setAfter((last) => ({
      id: (last?.id ?? 0) + 1,
      message: fillCopy(t('protocolBoard', 'moved'), {text: result.text, label: fieldLabel(result.to, labels)}),
      ...focus(result),
    }));
    return true;
  };

  const drop = (from: ProtocolFieldKey, index: number, to: ColumnId, text: string) => {
    // The list may have changed since the criterion was picked up: it is found by its text.
    const list = readValue(doc.form.getValues(), from) as string[];
    const carried = (item: string | undefined) => item?.trim() === text.trim();
    const at = carried(list[index]) ? index : list.findIndex(carried);
    if (at < 0) {
      toast.info(fillCopy(t('protocolBoard', 'gone'), {text: text.trim(), label: fieldLabel(from, labels)}));
      return;
    }
    // Read before the move renumbers the rows.
    const held = document.activeElement;
    move(from, at, to, (moved) => focusAfter(held, moved, at));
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
                disabled={!text.trim()}
                onMove={(to) => move(fieldKey, index, to, (moved) => ({focusId: moveButtonId(moved.to, moved.index)}))}
              />
            </div>
          </>,
        )}
      </div>
    );
  };

  return (
    <div className="@container/board flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="px-4 pt-3 empty:hidden">
        <AiLimitWarning preview={preview} />
      </div>
      {/* Explicit aria-live: the menu that hides the rest of the page while it closes leaves this one. */}
      <p role="status" aria-live="polite" className="sr-only">
        {/* Keyed: the same sentence twice is still a change to announce. */}
        <span key={after?.id}>{after?.message}</span>
      </p>
      <BoardDragContext onMove={drop}>
        <div
          role="region"
          data-board-pane
          tabIndex={0}
          aria-label={t('protocolBoard', 'boardLabel')}
          // Snapping would fight the pane's scrolling under a carried criterion.
          className="relative min-h-0 flex-1 snap-x snap-proximity overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring has-[[data-dragging]]:snap-none @[42rem]/board:snap-none"
        >
          <div className="grid min-h-full grid-flow-col auto-cols-[min(18rem,82%)] px-1 @[42rem]/board:auto-cols-[minmax(17rem,1fr)]">
            {CRITERIA_COLUMNS.map((column) => (
              <Column key={column.id} doc={doc} column={column} row={row} />
            ))}
          </div>
        </div>
      </BoardDragContext>
    </div>
  );
}
