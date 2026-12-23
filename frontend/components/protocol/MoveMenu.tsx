import {ArrowRightLeft} from 'lucide-react';
import {useRef} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {columnOf, CRITERIA_COLUMNS, type ColumnId} from '@/lib/protocol/criteria';
import {fieldId, ownerLabel, sideOf, type ProtocolFieldKey} from '@/lib/protocol/fields';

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
  onMove,
}: {
  doc: ProtocolDocumentApi;
  from: ProtocolFieldKey;
  index: number;
  name: string;
  disabled: boolean;
  /** True when it moved. */
  onMove: (to: ColumnId) => boolean;
}) {
  const home = columnOf(from);
  const moved = useRef(false);
  const label = t('protocolBoard', 'moveTo');
  return (
    <DropdownMenu>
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
            if (!event.currentTarget.matches(':focus-visible')) event.preventDefault();
          }}
          icon={<ArrowRightLeft strokeWidth={1.5} />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          // After a move the board puts the focus on the criterion where it went, not back here.
          if (!moved.current) return;
          moved.current = false;
          event.preventDefault();
        }}
      >
        <DropdownMenuLabel className="text-[13px] font-normal text-muted-foreground">
          {t('protocolBoard', sideOf(from) === 'include' ? 'moveMenuInclude' : 'moveMenuExclude')}
        </DropdownMenuLabel>
        {CRITERIA_COLUMNS.filter((column) => column !== home).map((column) => (
          <DropdownMenuItem
            key={column.id}
            className="[@media(pointer:coarse)]:min-h-11"
            onSelect={() => {
              moved.current = onMove(column.id);
            }}
          >
            <ElementLabel slot={column.slot} label={ownerLabel(column.inclusion, doc.ledger.read.labels)} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
