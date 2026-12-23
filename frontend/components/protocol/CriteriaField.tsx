import {Plus, X} from 'lucide-react';
import {Fragment, useState, type KeyboardEvent, type ReactNode} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useListDraft} from '@/hooks/protocol/useListDraft';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {fieldId, fieldLabel, listItems, ownerLabel, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {cn} from '@/lib/utils';

export const sideOf = (key: ProtocolFieldKey) => (PROTOCOL_FIELDS[key].label === 'inclusionLabel' ? 'include' : 'exclude');
export const SIDE_TINT = {include: 'bg-success/10', exclude: 'bg-destructive/10'} as const;

/** The text box of one criterion, by its place in the list. */
export const criterionId = (key: ProtocolFieldKey, index: number): string => `${fieldId(key)}-${index}`;
export const removeButtonId = (key: ProtocolFieldKey, index: number): string => `${fieldId(key)}-remove-${index}`;

function Word({children}: {children: string}) {
  return <span className="w-14 shrink-0 pt-1.5 text-[11px] font-medium text-foreground">{children}</span>;
}

/** One criterion's row, as the board is told about it. */
export interface CriterionAt {
  fieldKey: ProtocolFieldKey;
  index: number;
  text: string;
  /** "Population: Include 2". */
  name: string;
}

/** The board's row: it draws the field, handing it the control that comes before Remove. */
type BoardRow = (at: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) => ReactNode;

interface CriteriaFieldProps {
  doc: ProtocolDocumentApi;
  fieldKey: ProtocolFieldKey;
  /** The add row is open (the pair owns it, so that one side at a time is). */
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
  /** With it the list is laid out for a column: a heading names the side, no word leads each row. */
  column?: {row: BoardRow; add: ReactNode};
}

/**
 * One Include or Exclude list: a row per criterion, edited in place, tinted and worded by side. A
 * cleared row stays until its own X (it is dropped when saved): nothing moves under the pointer. The add
 * row opens on request, Enter adds and stays ready, leaving it empty closes it. What is typed in it is
 * the list's last item from its first character (useListDraft). Read-only, only the rows show.
 */
export function CriteriaField({doc, fieldKey, adding = false, onAddingChange, column}: CriteriaFieldProps) {
  const {value, setValue, onBlur, aiDraft, error} = useProtocolField<string[]>(doc, fieldKey);
  const {rows: criteria, setRows, text, type, add, leave} = useListDraft(value, setValue);
  const spec = PROTOCOL_FIELDS[fieldKey];
  const canEdit = doc.ledger.read.can_edit;
  const id = fieldId(fieldKey);
  const side = sideOf(fieldKey);
  const own = t('protocolFields', spec.label);
  const name = fieldLabel(fieldKey, doc.ledger.read.labels);
  const note = describedBy(id, aiDraft, error);
  
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };

  const word = column ? null : <Word>{own}</Word>;
  // Room for the X, and on the board for Move to beside it (44px apart on a coarse pointer).
  const room = !column ? 'pr-8' : canEdit ? 'pr-14 [@media(pointer:coarse)]:pr-[5.5rem]' : '';
  const rowName = (index: number) => fillCopy(t('protocol', 'criterionName'), {n: index + 1, label: name});
  const row = (criterion: string, index: number, beforeRemove?: ReactNode) => (
    <div className="flex items-start gap-2">
      {word}
      <div className="relative min-w-0 flex-1">
        <Textarea
          id={criterionId(fieldKey, index)}
          size="sm"
          className={cn(room, SIDE_TINT[side])}
          value={criterion}
          readOnly={!canEdit}
          aria-label={rowName(index)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={note}
          onChange={(event) => setRows(criteria.map((item, at) => (at === index ? event.target.value : item)))}
          onBlur={onBlur}
          onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
        />
        {beforeRemove}
        {canEdit && (
          <IconButton
            id={removeButtonId(fieldKey, index)}
            label={fillCopy(t('protocol', 'removeCriterion'), {n: index + 1, label: name})}
            size="icon-xs"
            icon={<X strokeWidth={1.5} />}
            onClick={() => setRows(criteria.filter((_, at) => at !== index))}
            className="absolute right-1 top-1 [@media(pointer:coarse)]:top-0"
          />
        )}
      </div>
    </div>
  );
  const rows = criteria.map((criterion, index) => (
    <Fragment key={index}>
      {column
        ? column.row({fieldKey, index, text: criterion, name: rowName(index)}, (beforeRemove) => row(criterion, index, beforeRemove))
        : row(criterion, index)}
    </Fragment>
  ));
  const count = column ? listItems(value).length : 0;

  return (
    <div className="space-y-1.5">
      {column && (
        <h3 className="text-[11px] font-semibold text-foreground">
          {own}{' '}
          {count > 0 && <span className="font-normal text-muted-foreground">{count}</span>}
        </h3>
      )}
      {aiDraft && <AiMark id={id} />}
      {canEdit ? (
        rows
      ) : value.length > 0 ? (
        <div id={id} tabIndex={-1} role="group" aria-label={name} className="space-y-1.5 outline-hidden">
          {rows}
        </div>
      ) : (
        <div id={id} tabIndex={-1} className="flex items-start gap-2 outline-hidden">
          {word}
          <p className="pt-1.5 text-[13px] text-muted-foreground">
            <span className="sr-only">{`${name}: `}</span>
            {t('protocol', 'notSpecified')}
          </p>
        </div>
      )}
      {canEdit && adding && (
        <div className="flex items-start gap-2">
          {word}
          <Textarea
            id={id}
            data-add-row
            size="sm"
            autoFocus
            className={cn('min-w-0 flex-1', column && 'scroll-mx-3', SIDE_TINT[side])}
            value={text}
            placeholder={t('protocolFields', spec.ask ?? spec.label)}
            aria-label={name}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={note}
            onChange={(event) => type(event.target.value)}
            onKeyDown={onKey}
            // In a column cut by the pane's edge, focusing alone leaves the field half out of sight.
            onFocus={(event) => column && event.currentTarget.scrollIntoView({block: 'nearest', inline: 'nearest'})}
            onBlur={(event) => {
              if (!leave(event)) return;
              onBlur();
              onAddingChange?.(false);
            }}
          />
        </div>
      )}
      <FieldError id={id} message={error} />
      {column?.add}
    </div>
  );
}

/**
 * The Include and Exclude lists of one element, and the two quiet buttons that add to them: side by
 * side under both lists in the document, each under its own list in a column of the board.
 */
export function CriteriaPair({
  doc,
  includeKey,
  excludeKey,
  boardRow,
}: {
  doc: ProtocolDocumentApi;
  includeKey: ProtocolFieldKey;
  excludeKey: ProtocolFieldKey;
  boardRow?: BoardRow;
}) {
  const [adding, setAdding] = useState<'include' | 'exclude' | null>(null);
  const canEdit = doc.ledger.read.can_edit;
  const owner = fillCopy(t('protocol', 'criterionOwner'), {label: ownerLabel(includeKey, doc.ledger.read.labels)});
  const button = (side: 'include' | 'exclude', key: ProtocolFieldKey) =>
    adding === side ? null : (
      <Button
        id={fieldId(key)}
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground hover:text-foreground"
        // The press must not move focus: an empty row that closes on blur would shift the button away.
        // The click leaves the open row itself, so text left in it is kept.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          setAdding(side);
        }}
      >
        <Plus aria-hidden="true" strokeWidth={1.5} />
        <span aria-hidden="true">
          {boardRow ? t('protocolBoard', 'add') : t('protocolFields', side === 'include' ? 'inclusionLabel' : 'exclusionLabel')}
        </span>
        <span className="sr-only">{`${t('protocol', side === 'include' ? 'addIncludeCriterion' : 'addExcludeCriterion')} ${owner}`}</span>
      </Button>
    );
  const list = (side: 'include' | 'exclude', key: ProtocolFieldKey) => (
    <CriteriaField
      doc={doc}
      fieldKey={key}
      adding={adding === side}
      onAddingChange={(open) => setAdding(open ? side : null)}
      column={boardRow && {row: boardRow, add: canEdit && <div className="-ml-2.5 flex [@media(pointer:coarse)]:-ml-3.5">{button(side, key)}</div>}}
    />
  );
  return (
    <div className={boardRow ? 'space-y-4' : 'space-y-2'}>
      {list('include', includeKey)}
      {list('exclude', excludeKey)}
      {canEdit && !boardRow && (
        <div className="-ml-2.5 flex [@media(pointer:coarse)]:-ml-3.5">
          {button('include', includeKey)}
          {button('exclude', excludeKey)}
        </div>
      )}
    </div>
  );
}
