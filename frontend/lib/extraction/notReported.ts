/** Where "Not reported" may be recorded, for one question and for a whole section at once. */
import {valuelessProposalKind} from '@/lib/ai-extraction/suggestionUtils';
import {isUncertaintyScale} from '@/lib/extraction/options';
import {isValueEmpty} from '@/lib/extraction/valueSemantics';
import {coordKey, type Coord} from '@/lib/runs/coord';
import type {AISuggestion} from '@/types/ai-extraction';
import type {ExtractionField} from '@/types/extraction';

export const NOT_REPORTED = {value: null, absent_reason: 'no_information'} as const;

export function offersNotReported(field: {allows_no_information?: boolean; allowed_values?: unknown}): boolean {
  return field.allows_no_information !== false && !isUncertaintyScale(field.allowed_values);
}

export interface SectionQuestion extends Coord {
  field: ExtractionField;
  value: unknown;
}

/**
 * The empty questions one click may mark. Left out: the field that names the
 * entry, a question where the AI has an answer this person has not looked at
 * yet (`withAnswer`), and one with an answer published before the article was
 * reopened (`withPublished`). The dialog says how many.
 */
export function notReportedTargets(
  questions: SectionQuestion[],
  suggestions: Record<string, AISuggestion> | undefined,
  publishedBefore: Record<string, unknown>,
): {targets: SectionQuestion[]; withAnswer: number; withPublished: number} {
  const allEmpty = questions.filter(
    (q) => offersNotReported(q.field) && !q.field.is_entity_key && isValueEmpty(q.value),
  );
  const empty = allEmpty.filter((q) => isValueEmpty(publishedBefore[coordKey(q.instanceId, q.fieldId)]));
  const hasAnswer = (q: SectionQuestion) => {
    const suggestion = suggestions?.[coordKey(q.instanceId, q.fieldId)];
    return suggestion?.status === 'pending' && valuelessProposalKind(suggestion.value) === null;
  };
  const targets = empty.filter((q) => !hasAnswer(q));
  return {targets, withAnswer: empty.length - targets.length, withPublished: allEmpty.length - empty.length};
}
