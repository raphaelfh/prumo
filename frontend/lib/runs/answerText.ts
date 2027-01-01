/**
 * One answer as a reader sees it: the option's label, a number with its unit,
 * "Other" with what was typed, a disposition by its name. Takes the form value
 * or the stored `{value}` envelope alike. Null = no answer.
 */
import { t } from '@/lib/copy';
import { absentReasonLabel } from '@/lib/extraction/absentReasonLabel';
import { optionLabelMap } from '@/lib/extraction/options';
import { isValueEmpty, unwrapValueEnvelope } from '@/lib/extraction/valueSemantics';

export interface AnswerField {
  allowed_values?: unknown;
}

export function answerText(raw: unknown, field?: AnswerField): string | null {
  const disposition = absentReasonLabel(raw);
  if (disposition !== null) return disposition;
  if (isValueEmpty(raw)) return null;
  const labels = optionLabelMap(field?.allowed_values);
  const one = (item: unknown) => labels.get(String(item)) ?? String(item);
  // A stored number with a unit is enveloped twice; the form holds it once.
  const outer = raw as { value?: unknown; unit?: unknown };
  const inner = unwrapValueEnvelope(raw);
  const measured = inner && typeof inner === 'object' && !Array.isArray(inner) && 'unit' in inner
    ? (inner as { value?: unknown; unit?: unknown })
    : outer && typeof outer === 'object' && 'unit' in outer ? outer : null;
  if (measured) {
    if (isValueEmpty(measured.value)) return null;
    return measured.unit ? `${String(measured.value)} ${String(measured.unit)}` : String(measured.value);
  }
  if (typeof inner === 'boolean') return inner ? t('extraction', 'yes') : t('extraction', 'no');
  if (Array.isArray(inner)) return inner.length ? inner.map(one).join(', ') : null;
  if (inner && typeof inner === 'object') {
    const choice = inner as { selected?: unknown; other_text?: unknown; other_texts?: unknown };
    if (Array.isArray(choice.selected)) {
      const others = Array.isArray(choice.other_texts) ? choice.other_texts.filter(Boolean) : [];
      const all = [...choice.selected.map(one), ...others.map(String)];
      return all.length ? all.join(', ') : null;
    }
    if ('selected' in choice) return String(choice.other_text || one(choice.selected));
    return JSON.stringify(inner);
  }
  return one(inner);
}
