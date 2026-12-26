import {ArrowRightLeft} from 'lucide-react';
import {useRef} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {columnOf, type ColumnId, type CriteriaColumn} from '@/lib/protocol/criteria';
import {fieldId, ownerLabel, sideOf, type ProtocolFieldKey} from '@/lib/protocol/fields';

/** On a row's button while the board places focus there after a pointer's move. */
export const QUIET_FOCUS = 'data-quiet-focus';

export const moveButtonId = (key: ProtocolFieldKey, index: number): string => `${fieldId(key)}-move-${index}`;

/**
 * "Move to…" of one criterion: the way to another element that needs no pointer. It lists columns, never
 * sides: an Include stays an Include.
 */
export function MoveMenu({
  doc,
  from,
  index,
  name,
  disabled,
  columns,
  onMove,
}: {
  doc: ProtocolDocumentApi;
  from: ProtocolFieldKey;
  index: number;
  name: string;
  disabled: boolean;
  /** The columns the board draws: a criterion never moves out of sight. */
  columns: readonly CriteriaColumn[];
  /** When it moved: what places the focus, to be run once the menu has closed. */
  onMove: (to: ColumnId, byPointer: boolean) => (() => void) | null;
}) {
  const home = columnOf(from);
  const place = useRef<(() => void) | null>(null);
  const byPointer = useRef(false);
  const label = t('protocolBoard', 'moveTo');
  return (
    <DropdownMenu onOpenChange={() => (byPointer.current = false)}>
      <DropdownMenuTrigger asChild>
        <IconButton
          id={moveButtonId(from, index)}
          label={`${label} ${name}`}
          // A disabled button with a tooltip would be a tab stop on nothing.
          tooltip={disabled ? false : label}
          disabled={disabled}
          size="icon-xs"
          // The tooltip is for a pointer over the button or a keyboard on it, not for focus put there
          // after a pointer move. Preventing the default keeps Radix from opening it on that focus.
          onFocus={(event) => {
            const button = event.currentTarget;
            if (button.hasAttribute(QUIET_FOCUS) || !button.matches(':focus-visible')) event.preventDefault();
          }}
          icon={<ArrowRightLeft strokeWidth={1.5} />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // Here the menu is gone. Until then, a pointer leaving an item takes the focus back into it.
        onCloseAutoFocus={(event) => {
          const run = place.current;
          if (!run) return;
          place.current = null;
          event.preventDefault();
          run();
        }}
      >
        <DropdownMenuLabel className="text-[13px] font-normal text-muted-foreground">
          {t('protocolBoard', sideOf(from) === 'include' ? 'moveMenuInclude' : 'moveMenuExclude')}
        </DropdownMenuLabel>
        {columns.filter((column) => column !== home).map((column) => (
          <DropdownMenuItem
            key={column.id}
            className="[@media(pointer:coarse)]:min-h-11"
            // A screen reader and the keyboard choose with no pointer event.
            onPointerUp={() => (byPointer.current = true)}
            onKeyDown={() => (byPointer.current = false)}
            onSelect={() => {
              place.current = onMove(column.id, byPointer.current);
            }}
          >
            <ElementLabel slot={column.slot} label={ownerLabel(column.inclusion, doc.ledger.read.labels)} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
