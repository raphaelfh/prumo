/**
 * Pure type-dispatched value editor — the input core of FieldInput, extracted
 * so non-form surfaces (the consensus override) can edit a typed value without
 * the AI chrome or the RunEditabilityContext coupling (which is read-only
 * during consensus and would disable a reused FieldInput).
 *
 * Emits exactly what the extraction form emits per field type, so any
 * consumer's payload is shape-identical to a reviewer's decision value:
 *   text     → string
 *   number   → string, or {value, unit} when the field carries units; text that
 *              is no number is never emitted, and the box says so
 *   date     → 'YYYY-MM-DD' string
 *   select   → string (or an "other" object via SelectWithOther)
 *   multiselect → string[] (or an "other" object via MultiSelectWithOther)
 *   boolean  → boolean; nothing is selected until the reader answers
 *   unknown  → string
 *
 * An `absent_reason` marker shows as an empty editor: DispositionRow shows it.
 *
 * @component
 */

import {useId, useState, type ComponentProps, type FormEvent, type ReactNode} from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SelectWithOther } from '@/components/ui/SelectWithOther';
import { MultiSelectWithOther } from '@/components/ui/MultiSelectWithOther';
import { readableOptions, type OptionItem } from '@/lib/extraction/options';
import { answerText } from '@/lib/runs/answerText';
import { isValueEmpty, valueAbsentReason } from '@/lib/extraction/valueSemantics';
import { extractUnit, extractValue } from '@/lib/ai-extraction/valueParser';
import { cn } from '@/lib/utils';
import { t } from '@/lib/copy';

export interface FieldValueEditorField {
  id: string;
  label: string;
  field_type: string;
  allowed_values?: unknown;
  unit?: string | null;
  allowed_units?: string[] | null;
  allow_other?: boolean;
  other_label?: string | null;
  other_placeholder?: string | null;
}

export interface FieldValueEditorProps {
  field: FieldValueEditorField;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  density?: 'default' | 'compact';
  /** Extra classes on every input variant (e.g. a validation border). */
  inputClassName?: string;
  /** Extra classes on the text/textarea variant only (AI-pending accent parity). */
  textAccentClassName?: string;
}

/**
 * A stored value as a string a controlled input can render.
 *
 * The old `value={x || ''}` lost every falsy-but-real answer. `0` is a
 * legitimate extraction result ("0 events observed"), and collapsing it to `''`
 * rendered a blank box that the emptiness oracle still counts as *answered* —
 * so the field also escaped the pending-required accent and nothing flagged it.
 * Only `null`/`undefined` are genuinely absent. Objects (a `{value,
 * absent_reason}` marker reaching a text-typed field) have no scalar rendering
 * and must not leak `[object Object]` into an input.
 */
function toInputValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return '';
  return String(value);
}

/**
 * Compact text editor: the Textarea primitive's `field-sizing: content` grows it from one
 * row (an empty field is 32px) to the 20rem cap, then it scrolls; the native resize handle
 * writes its own inline height. No JS measuring: it used to feed its own scrollHeight back
 * into `height` and ratcheted an empty field to ~230px.
 */
function CompactTextEditor(props: ComponentProps<typeof Textarea>) {
  return <Textarea {...props} rows={1}
    className={cn('min-h-8 max-h-80 px-2 py-1 text-sm', props.className)} />;
}

interface EditorProps {
  field: FieldValueEditorField;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  compact: boolean;
  className?: string;
}

/** Labels that ask for a paragraph: they open as a textarea. */
const LONG_TEXT_LABEL = /description|justification|comment|conclusion|result|method|analys[ie]s|discussion|observation/i;

/**
 * The browser hides the text of a number box that holds no number ("e3" reads
 * as ''), so the box says so while it is there and drops the text on blur:
 * what stays on screen is what is stored.
 */
function NumberEditor({field, value, onChange, disabled, compact, className, answered}: EditorProps & {answered: boolean}) {
  const messageId = useId();
  const [notANumber, setNotANumber] = useState(false);
  const number = extractValue(value);
  // Only units the server accepts: the configured ones (first is the
  // default), else the field's own unit. A stored unit the list no longer has
  // stays readable: the default in its place would change the number's meaning.
  const offered = field.allowed_units?.length ? field.allowed_units : field.unit ? [field.unit] : [];
  const storedUnit = extractUnit(value);
  const units = storedUnit && !offered.includes(storedUnit) ? [...offered, storedUnit] : offered;
  const unit = storedUnit ?? units[0];
  const choosesUnit = units.length > 1;
  const showMessage = notANumber && !answered;
  // The server refuses a changed number with such a unit, so the reader is asked for another one.
  const retiredUnit = !disabled && choosesUnit && !offered.includes(unit) ? unit : null;

  return (
    <div className="space-y-1">
      {/* The number never gives up its room: the unit goes to a second line first. */}
      <div className={cn('flex min-w-0 flex-wrap gap-2', compact && 'gap-1')}>
        <Input
          aria-label={field.label}
          aria-invalid={showMessage || undefined}
          aria-describedby={showMessage ? messageId : undefined}
          type="number"
          step="any"
          value={toInputValue(number)}
          // `onInput`: React skips `onChange` while the value stays ''.
          onInput={(e: FormEvent<HTMLInputElement>) => setNotANumber(e.currentTarget.validity.badInput)}
          onChange={(e) => onChange(choosesUnit ? { value: e.target.value, unit } : e.target.value)}
          onBlur={(e) => {
            if (e.currentTarget.validity.badInput) e.currentTarget.value = '';
          }}
          disabled={disabled}
          className={cn('h-8 w-auto min-w-20 flex-1 text-sm', compact && 'px-2', className, showMessage && 'border-destructive')}
        />
        {choosesUnit ? (
          <Select value={unit} onValueChange={(next) => onChange({ value: number, unit: next })} disabled={disabled}>
            <SelectTrigger aria-label={field.label} className={cn('h-8 w-auto min-w-32 max-w-full shrink-0', compact && 'min-w-0 gap-1 px-2')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {units.map((option, index) => (
                <SelectItem key={option} value={option}>
                  {option}
                  {index === 0 && (
                    <span className="ml-1 text-xs text-muted-foreground">{t('extraction', 'defaultUnit')}</span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : unit ? (
          <Badge variant="outline" className="shrink-0 self-center">{unit}</Badge>
        ) : null}
      </div>
      {showMessage && (
        <p id={messageId} role="alert" className="text-xs text-destructive">{t('extraction', 'fieldMustBeNumber')}</p>
      )}
      {retiredUnit && (
        <p role="status" className="text-xs text-warning">{t('extraction', 'fieldUnitRetired').replace('{{unit}}', retiredUnit)}</p>
      )}
    </div>
  );
}

function BooleanEditor({field, value, onChange, disabled}: EditorProps) {
  const id = useId();
  return (
    <RadioGroup
      aria-label={field.label}
      value={typeof value === 'boolean' ? String(value) : ''}
      onValueChange={(next) => onChange(next === 'true')}
      disabled={disabled}
      className="flex min-h-8 items-center gap-4"
    >
      {(['true', 'false'] as const).map((option) => (
        <div key={option} className="flex items-center gap-2">
          <RadioGroupItem value={option} id={`${id}-${option}`} />
          <Label htmlFor={`${id}-${option}`} className="text-sm font-normal">
            {t('extraction', option === 'true' ? 'yes' : 'no')}
          </Label>
        </div>
      ))}
    </RadioGroup>
  );
}

/** A question whose tool has no options: nothing can be picked, and a typed answer would fit no list. */
function NoOptions({children}: {children: ReactNode}) {
  return <p className="py-1.5 text-xs text-muted-foreground">{children}</p>;
}

/** The options, plus a stored answer the list no longer has: it stays readable until it is changed. */
function withStored(options: OptionItem[], value: unknown): OptionItem[] {
  return typeof value !== 'string' || value === '' || options.some((o) => o.value === value)
    ? options
    : [...options, { value, label: value }];
}

export function FieldValueEditor({
  field,
  value: stored,
  onChange,
  disabled,
  inputClassName,
  textAccentClassName,
  density = 'default',
}: FieldValueEditorProps) {
  const compact = density === 'compact';
  const marked = valueAbsentReason(stored) !== null;
  const value = marked ? '' : stored;
  // A box nobody can answer in must not invite an answer.
  const placeholder = (key: 'fieldPlaceholderEnter' | 'selectFieldPlaceholder') =>
    !disabled ? t('extraction', key) : marked ? undefined : t('extraction', 'fieldNotAnswered');
  const shared = { field, value, onChange, disabled, compact, className: inputClassName };
  const inputHeight = compact ? 'h-8 min-w-0 px-2' : 'h-8';

  switch (field.field_type) {
    case 'text': {
      const text = {
        'aria-label': field.label,
        value: toInputValue(value),
        onChange: (event: { target: { value: string } }) => onChange(event.target.value),
        placeholder: placeholder('fieldPlaceholderEnter'),
        disabled,
      };
      if (compact) return <CompactTextEditor key={field.id} {...text} className={cn(textAccentClassName, inputClassName)} />;
      if (LONG_TEXT_LABEL.test(field.label)) {
        return <Textarea {...text} className={cn('text-sm min-h-[80px]', textAccentClassName, inputClassName)} />;
      }
      return <Input {...text} className={cn(inputHeight, 'text-sm', textAccentClassName, inputClassName)} />;
    }

    case 'number':
      return <NumberEditor {...shared} answered={marked || toInputValue(extractValue(value)) !== ''} />;

    case 'date':
      return (
        <Input
          aria-label={field.label}
          type="date"
          value={toInputValue(value)}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={cn(inputHeight, 'text-sm', inputClassName)}
        />
      );

    case 'select': {
      const options = withStored(readableOptions(field.allowed_values), value);
      if (options.length === 0 && !field.allow_other) return <NoOptions>{t('extraction', 'fieldNoOptions')}</NoOptions>;
      if (field.allow_other) {
        return (
          <SelectWithOther
            ariaLabel={field.label}
            options={options}
            value={(value as any) || null}
            onChange={onChange}
            allowOther={true}
            otherLabel={field.other_label || t('extraction', 'otherSpecifyDefault')}
            otherPlaceholder={field.other_placeholder || undefined}
            disabled={disabled}
            placeholder={placeholder('selectFieldPlaceholder')}
            className={cn(inputHeight, 'text-sm', inputClassName)}
          />
        );
      }
      return (
        <Select value={typeof value === 'string' ? value : ''} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger aria-label={field.label} className={cn(inputHeight, 'text-sm', inputClassName)}>
            <SelectValue placeholder={placeholder('selectFieldPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }

    case 'multiselect': {
      const options = readableOptions(field.allowed_values);
      if (options.length === 0 && !field.allow_other) {
        // The comma box used to store free text here; what it stored stays readable.
        return <NoOptions>{isValueEmpty(value) ? t('extraction', 'fieldNoOptions') : answerText(value)}</NoOptions>;
      }
      return (
        <MultiSelectWithOther
          ariaLabel={field.label}
          options={options}
          value={(value as any) || null}
          onChange={onChange}
          allowOther={field.allow_other ?? false}
          size={compact ? 'sm' : undefined}
          className={cn(compact && 'min-w-0', inputClassName)}
          otherLabel={field.other_label || t('extraction', 'otherSpecifyDefault')}
          otherPlaceholder={field.other_placeholder || undefined}
          disabled={disabled}
          placeholder={placeholder('selectFieldPlaceholder')}
        />
      );
    }

    case 'boolean':
      return <BooleanEditor {...shared} />;

    default:
      return (
        <Input
          aria-label={field.label}
          value={toInputValue(value)}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={cn(inputHeight, 'text-sm', inputClassName)}
        />
      );
  }
}
