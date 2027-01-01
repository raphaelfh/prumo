/**
 * One stored answer as the words a reader sees, for every place that prints an
 * answer instead of editing it (AI answers, the comparison, consensus). Codes
 * become option labels; the stored value is never changed. The caller handles
 * "no value": null, '' and an `absent_reason` marker are not answers here.
 */
import {t} from '@/lib/copy';
import {optionLabelMap} from '@/lib/extraction/options';
import {isMultiOtherValue, isOtherObject} from '@/lib/validations/selectOther';

export interface AnswerField {
  fieldType?: string | null;
  allowedValues?: unknown;
}

export function answerText(value: unknown, field?: AnswerField): string {
  if (typeof value === 'boolean') return t('extraction', value ? 'yes' : 'no');
  const coded = field?.fieldType === 'select' || field?.fieldType === 'multiselect';
  const labels = coded ? optionLabelMap(field.allowedValues) : undefined;
  const one = (item: unknown): string => labels?.get(String(item)) ?? String(item);

  if (Array.isArray(value)) return value.map(one).join(', ');
  if (isOtherObject(value)) return (value as {other_text: string}).other_text;
  if (isMultiOtherValue(value)) return [...value.selected.map(one), ...value.other_texts].join(', ');
  if (value !== null && typeof value === 'object') {
    const {value: amount, unit} = value as {value?: unknown; unit?: unknown};
    if (amount === undefined || (amount !== null && typeof amount === 'object')) return JSON.stringify(value);
    return unit ? `${String(amount)} ${String(unit)}` : one(amount);
  }
  return one(value);
}
