import {Plus, X} from 'lucide-react';
import {useState, type KeyboardEvent} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useListDraft} from '@/hooks/protocol/useListDraft';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {fieldId, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {cn} from '@/lib/utils';

const isInclude = (key: ProtocolFieldKey): boolean => PROTOCOL_FIELDS[key].label === 'inclusionLabel';
const TINT = {include: 'bg-success/10', exclude: 'bg-destructive/10'} as const;

/** "Population: " for a PICOTS list, "General criteria: " for the general one. */
function ownerOf(doc: ProtocolDocumentApi, key: ProtocolFieldKey): string {
  const {slot} = PROTOCOL_FIELDS[key];
  return slot ? (doc.ledger.read.labels[slot] ?? '') : t('protocol', 'generalCriteria');
}

function Word({children}: {children: string}) {
  return <span className="w-14 shrink-0 pt-1.5 text-[11px] font-medium text-foreground">{children}</span>;
}

interface CriteriaFieldProps {
  doc: ProtocolDocumentApi;
  fieldKey: ProtocolFieldKey;
  /** The add row is open (the pair owns it, so that one side at a time is). */
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
}

/**
 * One Include or Exclude list: a row per criterion, edited in place, tinted and worded by side. A
 * cleared row stays until its own X (it is dropped when saved): nothing moves under the pointer. The add
 * row opens on request, Enter adds and stays ready, leaving it empty closes it. What is typed in it is
 * the list's last item from its first character (useListDraft). Read-only, only the rows show.
 */
export function CriteriaField({doc, fieldKey, adding = false, onAddingChange}: CriteriaFieldProps) {
  const {value, setValue, onBlur, aiDraft, error} = useProtocolField<string[]>(doc, fieldKey);
  const {rows: criteria, setRows, text, type, add, leave} = useListDraft(value, setValue);
  const spec = PROTOCOL_FIELDS[fieldKey];
  const canEdit = doc.ledger.read.can_edit;
  const id = fieldId(fieldKey);
  const side = isInclude(fieldKey) ? 'include' : 'exclude';
  const own = t('protocolFields', spec.label);
  const name = `${ownerOf(doc, fieldKey)}: ${own}`;
  const note = describedBy(id, aiDraft, error);
  const fill = (template: string, n: number) => template.replace('{{n}}', String(n)).replace('{{label}}', name);

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };

  const rows = criteria.map((criterion, index) => (
    <div key={index} className="flex items-start gap-2">
      <Word>{own}</Word>
      <div className="relative min-w-0 flex-1">
        <Textarea
          size="sm"
          className={cn('pr-8', TINT[side])}
          value={criterion}
          readOnly={!canEdit}
          aria-label={fill(t('protocol', 'criterionName'), index + 1)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={note}
          onChange={(event) => setRows(criteria.map((item, at) => (at === index ? event.target.value : item)))}
          onBlur={onBlur}
          onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
        />
        {canEdit && (
          <IconButton
            label={fill(t('protocol', 'removeCriterion'), index + 1)}
            size="icon-xs"
            icon={<X strokeWidth={1.5} />}
            onClick={() => setRows(criteria.filter((_, at) => at !== index))}
            className="absolute right-1 top-1 [@media(pointer:coarse)]:top-0"
          />
        )}
      </div>
    </div>
  ));

  return (
    <div className="space-y-1.5">
      {aiDraft && <AiMark id={id} />}
      {canEdit ? (
        rows
      ) : value.length > 0 ? (
        <div id={id} tabIndex={-1} role="group" aria-label={name} className="space-y-1.5 outline-hidden">
          {rows}
        </div>
      ) : (
        <div id={id} tabIndex={-1} className="flex items-start gap-2 outline-hidden">
          <Word>{own}</Word>
          <p className="pt-1.5 text-[13px] text-muted-foreground">
            <span className="sr-only">{`${name}: `}</span>
            {t('protocol', 'notSpecified')}
          </p>
        </div>
      )}
      {canEdit && adding && (
        <div className="flex items-start gap-2">
          <Word>{own}</Word>
          <Textarea
            id={id}
            size="sm"
            autoFocus
            className={cn('min-w-0 flex-1', TINT[side])}
            value={text}
            placeholder={t('protocolFields', spec.ask ?? spec.label)}
            aria-label={name}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={note}
            onChange={(event) => type(event.target.value)}
            onKeyDown={onKey}
            onBlur={(event) => {
              if (!leave(event)) return;
              onBlur();
              onAddingChange?.(false);
            }}
          />
        </div>
      )}
      <FieldError id={id} message={error} />
    </div>
  );
}

/** The Include and Exclude lists of one element, and the two quiet buttons that add to them. */
export function CriteriaPair({
  doc,
  includeKey,
  excludeKey,
}: {
  doc: ProtocolDocumentApi;
  includeKey: ProtocolFieldKey;
  excludeKey: ProtocolFieldKey;
}) {
  const [adding, setAdding] = useState<'include' | 'exclude' | null>(null);
  const canEdit = doc.ledger.read.can_edit;
  const owner = t('protocol', 'criterionOwner').replace('{{label}}', ownerOf(doc, includeKey));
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
        <span aria-hidden="true">{t('protocolFields', side === 'include' ? 'inclusionLabel' : 'exclusionLabel')}</span>
        <span className="sr-only">{`${t('protocol', side === 'include' ? 'addIncludeCriterion' : 'addExcludeCriterion')} ${owner}`}</span>
      </Button>
    );
  return (
    <div className="space-y-2">
      <CriteriaField doc={doc} fieldKey={includeKey} adding={adding === 'include'} onAddingChange={(open) => setAdding(open ? 'include' : null)} />
      <CriteriaField doc={doc} fieldKey={excludeKey} adding={adding === 'exclude'} onAddingChange={(open) => setAdding(open ? 'exclude' : null)} />
      {canEdit && (
        <div className="-ml-2.5 flex [@media(pointer:coarse)]:-ml-3.5">
          {button('include', includeKey)}
          {button('exclude', excludeKey)}
        </div>
      )}
    </div>
  );
}
