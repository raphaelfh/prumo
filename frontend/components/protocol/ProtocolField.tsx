import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {CriteriaField} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {StageField} from '@/components/protocol/StageField';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {TagInput} from '@/components/settings';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {
  fieldId,
  fieldLabel,
  PROTOCOL_FIELDS,
  readValue,
  type FieldValue,
  type ProtocolFieldKey,
} from '@/lib/protocol/fields';
import {cn} from '@/lib/utils';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

const STATUSES = [
  ['ongoing', 'statusOngoing'],
  ['completed_not_published', 'statusCompletedNotPublished'],
  ['completed_published', 'statusCompletedPublished'],
  ['completed_published_being_updated', 'statusCompletedUpdating'],
  ['discontinued', 'statusDiscontinued'],
] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const READ_ONLY = 'read-only:bg-muted';

/** One field of the page, by what kind of value it holds. */
export function ProtocolField({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const control = PROTOCOL_FIELDS[fieldKey].control;
  if (control === 'criteria') return <CriteriaField doc={doc} fieldKey={fieldKey} />;
  if (control === 'stage') return <StageField doc={doc} fieldKey={fieldKey} />;
  return <ValueField doc={doc} fieldKey={fieldKey} />;
}

function ValueField({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const {value, setValue, onBlur, aiDraft, error} = useProtocolField<FieldValue>(doc, fieldKey);
  const spec = PROTOCOL_FIELDS[fieldKey];
  const {labels, can_edit: canEdit, document} = doc.ledger.read;
  const id = fieldId(fieldKey);
  const label = fieldLabel(fieldKey, labels);
  const ask = spec.ask ? t('protocolFields', spec.ask) : undefined;
  const text = typeof value === 'string' ? value : '';
  const common = {
    id,
    placeholder: ask,
    readOnly: !canEdit,
    'aria-invalid': error ? ('true' as const) : undefined,
    'aria-describedby': describedBy(id, aiDraft, error),
    onBlur,
  };
  const heading = spec.slot && spec.control === 'prose' ? (
    <ElementLabel slot={spec.slot} label={label} htmlFor={id} />
  ) : (
    <Label htmlFor={id}>{label}</Label>
  );
  const head = (
    <div className="flex items-baseline gap-2">
      {heading}
      {aiDraft && <AiMark id={id} />}
    </div>
  );

  switch (spec.control) {
    case 'switch':
      return (
        <div className="flex items-center gap-3">
          <Switch
            id={id}
            checked={value === true}
            disabled={!canEdit}
            onCheckedChange={setValue}
            aria-describedby={describedBy(id, aiDraft, error)}
          />
          {head}
        </div>
      );
    case 'tags':
      return (
        <div className="space-y-1.5">
          {head}
          <TagInput
            id={id}
            aria-describedby={describedBy(id, aiDraft, error)}
            placeholder={ask}
            addLabel={t('protocol', 'addCriterion').replace('{{label}}', label)}
            items={Array.isArray(value) ? value : []}
            disabled={!canEdit}
            onAdd={(item) => setValue([...(Array.isArray(value) ? value : []), item])}
            onRemove={(index) => setValue((value as string[]).filter((_, at) => at !== index))}
          />
          <FieldError id={id} message={error} />
        </div>
      );
    case 'reviewType':
    case 'status': {
      const options: (readonly [string, string])[] =
        spec.control === 'reviewType'
          ? (Object.keys(REVIEW_TYPES) as ReviewType[]).map((type) => [type, REVIEW_TYPES[type].label])
          : STATUSES.map(([option, copy]) => [option, t('protocol', copy)]);
      const current = typeof value === 'string' ? value : '';
      return (
        <div className="space-y-1.5">
          {head}
          <Select value={current} disabled={!canEdit} onValueChange={setValue}>
            <SelectTrigger
              id={id}
              size="sm"
              aria-invalid={common['aria-invalid']}
              aria-describedby={common['aria-describedby']}
            >
              <SelectValue placeholder={ask} />
            </SelectTrigger>
            <SelectContent>
              {options.map(([option, name]) => (
                <SelectItem key={option} value={option}>
                  {name}
                </SelectItem>
              ))}
              {current !== '' && !options.some(([option]) => option === current) && (
                <SelectItem value={current}>{current}</SelectItem>
              )}
            </SelectContent>
          </Select>
          <FieldError id={id} message={error} />
        </div>
      );
    }
    case 'title':
      return (
        <div className="space-y-1.5">
          {head}
          <Textarea
            {...common}
            size="sm"
            value={text}
            className={cn(READ_ONLY, 'text-base font-medium md:text-base')}
            onChange={(event) => setValue(event.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
            onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          />
          <FieldError id={id} message={error} />
        </div>
      );
    case 'prose':
      return (
        <div className="space-y-1.5">
          {head}
          <Textarea
            {...common}
            size="sm"
            value={text}
            className={cn(READ_ONLY, !spec.slot && 'min-h-16')}
            onChange={(event) => setValue(event.target.value)}
          />
          <FieldError id={id} message={error} />
        </div>
      );
    default: {
      // A date is a native date only while what was read is one: an agent may have stored "January 2015".
      const loaded = readValue(document, fieldKey);
      const native = spec.control === 'date' && typeof loaded === 'string' && (loaded === '' || ISO_DATE.test(loaded));
      return (
        <div className="space-y-1.5">
          {head}
          <Input
            {...common}
            size="sm"
            type={native ? 'date' : 'text'}
            inputMode={spec.control === 'email' ? 'email' : spec.control === 'url' ? 'url' : undefined}
            value={text}
            className={READ_ONLY}
            onChange={(event) => setValue(event.target.value)}
          />
          <FieldError id={id} message={error} />
        </div>
      );
    }
  }
}
