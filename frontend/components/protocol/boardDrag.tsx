/**
 * dnd-kit plumbing of the board's drag: a criterion's grip to another column, with a mouse or pen.
 * MouseSensor alone: on touch the board scrolls, and Move to… is the way there and for a keyboard.
 *
 * A drop goes to the board's own move, so it says and keeps what the menu does; dnd-kit announces
 * nothing. The column is the target and the side comes from the criterion, so no drop can turn an
 * Include into an Exclude.
 */
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {GripVertical} from 'lucide-react';
import {useState, type ComponentProps, type ReactNode} from 'react';
import {createPortal} from 'react-dom';

import {sideOf, SIDE_TINT, type CriterionAt} from '@/components/protocol/CriteriaField';
import {t} from '@/lib/copy';
import {columnOf, type ColumnId} from '@/lib/protocol/criteria';
import {PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {cn} from '@/lib/utils';

interface CriterionDrag {
  fieldKey: ProtocolFieldKey;
  index: number;
  text: string;
}

type OnMove = (from: ProtocolFieldKey, index: number, to: ColumnId) => void;

const silent = () => undefined;

/** Sensors, collision, silence and onDragEnd, for DndContext. */
export function useBoardDrag(onMove: OnMove) {
  return {
    sensors: useSensors(useSensor(MouseSensor, {activationConstraint: {distance: 6}})),
    collisionDetection: pointerWithin,
    accessibility: {
      container: document.body,
      // The board places the focus; the grip takes none.
      restoreFocus: false,
      screenReaderInstructions: {draggable: ''},
      announcements: {onDragStart: silent, onDragOver: silent, onDragEnd: silent, onDragCancel: silent},
    },
    onDragEnd: ({active, over}: DragEndEvent) => {
      const from = active.data.current as CriterionDrag;
      if (!over || over.id === columnOf(from.fieldKey)?.id) return;
      onMove(from.fieldKey, from.index, over.id as ColumnId);
    },
  };
}

/** What follows the pointer: the criterion's text on the tint of its side, under the side's word. */
function DragCard({fieldKey, text}: CriterionDrag) {
  return (
    <div data-drag-card className="w-64 cursor-grabbing rounded-md bg-popover p-1 shadow-lg ring-1 ring-border">
      <div className={cn('rounded-sm px-2 py-1.5', SIDE_TINT[sideOf(fieldKey)])}>
        <span className="block text-[11px] font-medium text-foreground">{t('protocolFields', PROTOCOL_FIELDS[fieldKey].label)}</span>
        <span className="line-clamp-3 whitespace-pre-wrap break-words text-[13px] text-foreground">{text}</span>
      </div>
    </div>
  );
}

export function BoardDragContext({onMove, children}: {onMove: OnMove; children: ReactNode}) {
  const board = useBoardDrag(onMove);
  const [carried, setCarried] = useState<CriterionDrag | null>(null);
  return (
    <DndContext
      {...board}
      onDragStart={({active}) => {
        // An open add row is left as by a click elsewhere: what was typed in it stays, as a row.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && 'addRow' in focused.dataset) focused.blur();
        setCarried(active.data.current as CriterionDrag);
      }}
      onDragCancel={() => setCarried(null)}
      onDragEnd={(event) => {
        setCarried(null);
        board.onDragEnd(event);
      }}
    >
      {children}
      {createPortal(
        // No drop animation: it would fly back to the row the criterion has just left.
        <DragOverlay dropAnimation={null}>{carried && <DragCard {...carried} />}</DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

/** The whole column is the target; it is shaded while it would take the carried criterion. */
export function DropColumn({id, className, ...props}: Omit<ComponentProps<'section'>, 'id'> & {id: ColumnId}) {
  const {setNodeRef, isOver, active} = useDroppable({id});
  const from = active?.data.current as CriterionDrag | undefined;
  const taking = isOver && from !== undefined && columnOf(from.fieldKey)?.id !== id;
  return <section ref={setNodeRef} className={cn(className, taking && 'bg-muted/60')} {...props} />;
}

/** The only part that starts a drag, so that text in a criterion is still selected with the mouse. */
export function DragGrip({at: {fieldKey, index, text}}: {at: CriterionAt}) {
  const {setNodeRef, listeners, isDragging} = useDraggable({
    id: `${fieldKey}#${index}`,
    data: {fieldKey, index, text} satisfies CriterionDrag,
  });
  if (!text.trim()) return null;
  return (
    <span
      ref={setNodeRef}
      aria-hidden="true"
      data-grip
      data-dragging={isDragging || undefined}
      {...listeners}
      onMouseDown={(event) => {
        // dnd-kit first: it ignores a press already prevented. Then the focus stays where it is.
        listeners?.onMouseDown?.(event);
        event.preventDefault();
      }}
      className="absolute -left-4 top-0.5 flex h-7 w-4 cursor-grab items-center justify-center rounded-sm text-muted-foreground/60 hover:bg-muted hover:text-foreground [@media(pointer:coarse)]:hidden"
    >
      <GripVertical className="size-3.5" strokeWidth={1.5} />
    </span>
  );
}
