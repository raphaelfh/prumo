import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {CriteriaField} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {ReviewTypeField} from '@/components/protocol/ReviewTypeField';
import {StrategyFieldLine} from '@/components/protocol/search/StrategyFieldLine';
import {StageField} from '@/components/protocol/StageField';
import {StartingTextMenu} from '@/components/protocol/StartingTextMenu';
import {StrategyTabs} from '@/components/protocol/StrategyTabs';
import {TryAnother} from '@/components/protocol/TryAnother';
import {UsualDatabases} from '@/components/protocol/UsualDatabases';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {TagInput} from '@/components/settings';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useListDraft} from '@/hooks/protocol/useListDraft';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {
  fieldId,
  fieldLabel,
  PROTOCOL_FIELDS,
  readValue,
  REVIEW_STATUSES,
  type FieldValue,
  type ProtocolFieldKey,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {announcesQueries, announcesTexts} from '@/lib/protocol/frames';
import {isStartingField} from '@/lib/protocol/startingTexts';
import {cn} from '@/lib/utils';

/** A date the native control can show: ISO-shaped and on the calendar ("2026-02-30" is not). */
function isRealDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const NO_TAGS: string[] = [];
const READ_ONLY = 'read-only:bg-muted';

interface ProtocolFieldProps {
  doc: ProtocolDocumentApi;
  fieldKey: ProtocolFieldKey;
  /** Before the ids of a field drawn a second time, outside the document. Only the fields of one value take it. */
  idPrefix?: string;
}

/** One field of the page, by what kind of value it holds. */
export function ProtocolField({doc, fieldKey, idPrefix}: ProtocolFieldProps) {
  const control = PROTOCOL_FIELDS[fieldKey].control;
  if (control === 'criteria') return <CriteriaField doc={doc} fieldKey={fieldKey} />;
  if (control === 'stage') return <StageField doc={doc} fieldKey={fieldKey} />;
  if (control === 'reviewType') return <ReviewTypeField doc={doc} />;
  if (fieldKey === 'search_strategy' && !idPrefix && announcesQueries(doc.ledger.read)) {
    return (
      <StrategyTabs doc={doc}>
        <ValueField doc={doc} fieldKey={fieldKey} bare />
      </StrategyTabs>
    );
  }
  return <ValueField doc={doc} fieldKey={fieldKey} idPrefix={idPrefix} />;
}

/** `bare`: without its label, which stands over the tabs of the strategy. */
function ValueField({doc, fieldKey, idPrefix, bare = false}: ProtocolFieldProps & {bare?: boolean}) {
  const {value, setValue, onBlur, aiDraft, error} = useProtocolField<FieldValue>(doc, fieldKey);
  // Only a tag list has one; for any other field it stays empty.
  const tags = useListDraft(Array.isArray(value) ? value : NO_TAGS, setValue, {unique: true});
  const spec = PROTOCOL_FIELDS[fieldKey];
  const {labels, can_edit: canEdit, document} = doc.ledger.read;
  const id = fieldId(fieldKey, idPrefix);
  const label = fieldLabel(fieldKey, labels);
  // A question invites an answer: a reader, who cannot give one, reads that the field is empty.
  const ask = !canEdit ? t('protocol', 'notSpecified') : spec.ask ? t('protocolFields', spec.ask) : undefined;
  const text = typeof value === 'string' ? value : '';
  // What was read decides the shape of the control, so typing never changes it.
  const loaded = readValue(document, fieldKey);
  const loadedBreaks = typeof loaded === 'string' && /[\r\n]/.test(loaded);
  const common = {
    id,
    placeholder: ask,
    readOnly: !canEdit,
    'aria-invalid': error ? ('true' as const) : undefined,
    'aria-describedby': describedBy(id, aiDraft, error),
    onBlur,
  };
  // A read-only list of chips has no input for a label to point at: the label names the list.
  const labelId = `${id}-label`;
  const heading = spec.control === 'tags' && !canEdit ? (
    <span id={labelId} className="text-[13px] font-medium text-foreground">
      {label}
    </span>
  ) : spec.slot && spec.control === 'prose' ? (
    <ElementLabel slot={spec.slot} label={label} htmlFor={id} />
  ) : fieldKey === 'study_design.types' ? (
    <ElementLabel label={label} htmlFor={id} />
  ) : (
    <Label htmlFor={id}>{label}</Label>
  );
  const head = (
    // The row wraps: on a narrow page the menu goes under the label, never over it.
    <div className="flex flex-wrap items-baseline gap-2">
      {heading}
      {aiDraft && <AiMark id={id} />}
      {isStartingField(fieldKey) && canEdit && announcesTexts(doc.ledger.read) && (
        <StartingTextMenu doc={doc} fieldKey={fieldKey} label={label} />
      )}
    </div>
  );

  switch (spec.control) {
    case 'switch': {
      // Only the AI switch withholds anything from the AI: another switch must not claim to.
      const hintId = fieldKey === 'picots_enabled' ? `${id}-hint` : undefined;
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <Switch
              id={id}
              checked={value === true}
              disabled={!canEdit}
              onCheckedChange={setValue}
              aria-describedby={[describedBy(id, aiDraft, error), hintId].filter(Boolean).join(' ') || undefined}
            />
            {head}
          </div>
          {hintId && (
            <p id={hintId} className="text-[13px] text-muted-foreground">
              {t('protocol', 'aiSwitchHint')}
            </p>
          )}
        </div>
      );
    }
    case 'tags':
      return (
        <div className="space-y-1.5">
          {head}
          <TagInput
            id={id}
            labelledBy={labelId}
            aria-describedby={describedBy(id, aiDraft, error)}
            placeholder={ask}
            addLabel={fillCopy(t('protocol', 'addCriterion'), {label})}
            items={tags.rows}
            disabled={!canEdit}
            emptyText={t('protocol', 'notSpecified')}
            text={tags.text}
            onTextChange={tags.type}
            onAdd={tags.add}
            onBlur={tags.leave}
            onRemove={(index) => tags.setRows(tags.rows.filter((_, at) => at !== index))}
          />
          <FieldError id={id} message={error} />
          {fieldKey === 'protocol_metadata.databases' && canEdit && (
            <UsualDatabases doc={doc} databases={value as string[]} boxId={id} />
          )}
        </div>
      );
    case 'status': {
      const options = REVIEW_STATUSES.map(([option, copy]) => [option, t('protocol', copy)] as const);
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
            {/* Never wider than the room there is. */}
            <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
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
            grip={false}
            {...common}
            size="sm"
            value={text}
            className={cn(READ_ONLY, 'text-2xl font-semibold leading-snug md:text-2xl [@media(pointer:coarse)]:text-2xl')}
            onChange={(event) => setValue(loadedBreaks ? event.target.value : event.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
            onKeyDown={(event) => !loadedBreaks && event.key === 'Enter' && event.preventDefault()}
          />
          <FieldError id={id} message={error} />
        </div>
      );
    case 'prose':
      return (
        <div className="space-y-1.5">
          {!bare && head}
          <Textarea
            grip={false}
            {...common}
            size="sm"
            value={text}
            className={READ_ONLY}
            onChange={(event) => setValue(event.target.value)}
          />
          <FieldError id={id} message={error} />
          {/* `aiDraft` is false while the question has an unsaved edit. */}
          {fieldKey === 'protocol_metadata.review_question' && <TryAnother doc={doc} offered={aiDraft} />}
          {fieldKey === 'search_strategy' && !idPrefix && <StrategyFieldLine doc={doc} />}
        </div>
      );
    default: {
      // A date is a native date only while what was read is one: an agent may have stored "January 2015".
      const native = spec.control === 'date' && typeof loaded === 'string' && (loaded === '' ? canEdit : isRealDate(loaded));
      // An input would drop a stored line break from view and join the words on the next edit.
      if (loadedBreaks) {
        return (
          <div className="space-y-1.5">
            {head}
            <Textarea {...common} grip={false} size="sm" value={text} className={READ_ONLY} onChange={(event) => setValue(event.target.value)} />
            <FieldError id={id} message={error} />
          </div>
        );
      }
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
