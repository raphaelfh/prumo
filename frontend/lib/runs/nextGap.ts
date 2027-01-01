/**
 * "What is next to answer", computed from the form's data: every question of
 * every entry, in the order the form shows them, on screen or not. Finish, the
 * next-question control and its shortcuts all ask here, so none of them can say
 * "nothing left" while a gap waits under another entry's tab.
 */
import { coordKey, type Coord } from '@/lib/runs/coord';

export interface FormQuestion extends Coord {
  sectionId: string;
  label: string;
  /** Where the question is, in words: its entry ("Model 2"), or its section when nothing repeats. */
  place: string;
  /** Not answered, and whether an answer is owed; null when it has one or is not asked here. */
  gap: 'required' | 'optional' | null;
}

/** The gap a person is taken to, as the message names it. */
export type RunGap = Pick<FormQuestion, 'label' | 'place'>;

/**
 * The next question after `from` that is a gap, going round to the start; the
 * question at `from` itself comes last. `from` null starts at the top. Every
 * required question comes before the first optional one, unless the caller says
 * with `isGap` what else it looks for.
 */
export function nextGap<Q extends FormQuestion>(
  questions: readonly Q[],
  from: Coord | null,
  isGap?: (question: Q) => boolean,
): Q | null {
  const at = from ? questions.findIndex((q) => coordKey(q.instanceId, q.fieldId) === coordKey(from.instanceId, from.fieldId)) : -1;
  const round = [...questions.slice(at + 1), ...questions.slice(0, at + 1)];
  if (isGap) return round.find(isGap) ?? null;
  return round.find((question) => question.gap === 'required') ?? round.find((question) => question.gap === 'optional') ?? null;
}
