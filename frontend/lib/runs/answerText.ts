/**
 * One answer as a reader sees it: the option's label, a number with its unit,
 * "Other" with what was typed, a disposition by its name. Takes the form value
 * or the stored `{value}` envelope alike. Null = no answer. Words only: the
 * stored value is never changed.
 */
import { t } from '@/lib/copy';
import { absentReasonLabel } from '@/lib/extraction/absentReasonLabel';
import { optionLabelMap } from '@/lib/extraction/options';
import { offeredUnits } from '@/lib/extraction/units';
import { isValueEmpty, toFormValue } from '@/lib/extraction/valueSemantics';

export interface AnswerField {
  /** Options count only on a choice: a letter typed in a text field stays a letter. */
  field_type?: string | null;
  allowed_values?: unknown;
  unit?: string | null;
  allowed_units?: unknown;
}

export function answerText(raw: unknown, field?: AnswerField): string | null {
  const disposition = absentReasonLabel(raw);
  if (disposition !== null) return disposition;
  if (isValueEmpty(raw)) return null;
  const coded = !field?.field_type || field.field_type === 'select' || field.field_type === 'multiselect';
  const labels = optionLabelMap(coded ? field?.allowed_values : null);
  const one = (item: unknown) => labels.get(String(item)) ?? String(item);
  const inner = toFormValue(raw);
  if (inner && typeof inner === 'object' && 'unit' in inner) {
    const measured = inner as { value?: unknown; unit?: unknown };
    return isValueEmpty(measured.value) ? null : `${String(measured.value)} ${String(measured.unit)}`;
  }
  if (typeof inner === 'boolean') return inner ? t('extraction', 'yes') : t('extraction', 'no');
  if (Array.isArray(inner)) return inner.map(one).join(', ');
  if (inner && typeof inner === 'object') {
    const choice = inner as { selected?: unknown; other_text?: unknown; other_texts?: unknown };
    if (Array.isArray(choice.selected)) {
      const others = Array.isArray(choice.other_texts) ? choice.other_texts.filter(Boolean) : [];
      return [...choice.selected.map(one), ...others.map(String)].join(', ');
    }
    if ('selected' in choice) return String(choice.other_text || one(choice.selected));
    return JSON.stringify(inner);
  }
  // The one unit a question has is not stored with the answer. Of several, none is named that nobody chose.
  const units = field?.field_type === 'number' ? offeredUnits(field) : [];
  return units.length === 1 ? `${String(inner)} ${units[0]}` : one(inner);
}
