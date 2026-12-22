import {X} from 'lucide-react';
import {useState, type KeyboardEvent} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {fieldId, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';

/**
 * One Include or Exclude list: every criterion a text of its own, edited in place, and one more row
 * at the end. Text left in that row is added when the field is left, so Save never loses it.
 */
export function CriteriaField({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const {value, setValue, onBlur, aiDraft, error} = useProtocolField<string[]>(doc, fieldKey);
  const [draft, setDraft] = useState('');
  const spec = PROTOCOL_FIELDS[fieldKey];
  const {labels, can_edit: canEdit} = doc.ledger.read;
  const id = fieldId(fieldKey);
  const prefix = `${spec.slot ? (labels[spec.slot] ?? '') : t('protocol', 'generalCriteria')}: `;
  const own = t('protocolFields', spec.label);

  const commit = () => {
    const text = draft.trim();
    if (text) setValue([...value, text]);
    setDraft('');
  };
  const onDraftKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commit();
  };
  const fill = (template: string, n: number) =>
    template.replace('{{n}}', String(n)).replace('{{label}}', `${prefix}${own}`);

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <Label htmlFor={canEdit ? id : undefined}>
          <span className="sr-only">{prefix}</span>
          {own}
        </Label>
        {aiDraft && <AiMark id={id} />}
      </div>
      {value.map((criterion, index) => (
        <div key={index} className="relative">
          <Textarea
            size="sm"
            className="pr-8"
            value={criterion}
            readOnly={!canEdit}
            aria-label={fill(t('protocol', 'criterionName'), index + 1)}
            aria-invalid={error ? 'true' : undefined}
            onChange={(event) => setValue(value.map((item, at) => (at === index ? event.target.value : item)))}
            onBlur={() => {
              if (!criterion.trim()) setValue(value.filter((_, at) => at !== index));
              onBlur();
            }}
            onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          />
          {canEdit && (
            <IconButton
              label={fill(t('protocol', 'removeCriterion'), index + 1)}
              size="icon-xs"
              icon={<X strokeWidth={1.5} />}
              onClick={() => setValue(value.filter((_, at) => at !== index))}
              className="absolute right-1 top-1 [@media(pointer:coarse)]:top-0"
            />
          )}
        </div>
      ))}
      {canEdit && (
        <Textarea
          id={id}
          size="sm"
          value={draft}
          placeholder={t('protocolFields', spec.ask ?? spec.label)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, aiDraft, error)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onDraftKey}
          onBlur={() => {
            commit();
            onBlur();
          }}
        />
      )}
      <FieldError id={id} message={error} />
    </div>
  );
}
