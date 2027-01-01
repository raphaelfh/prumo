/**
 * Utilities for formatting and handling AI suggestions
 *
 * Pure functions for formatting suggestion values for UI display.
 */

import type {AISuggestion} from '@/types/ai-extraction';
import {isValueEmpty, valueAbsentReason} from '@/lib/extraction/valueSemantics';
import {answerText} from '@/lib/runs/answerText';
import {absentReasonLabel} from '@/lib/extraction/absentReasonLabel';
import {t} from '@/lib/copy';

/**
 * Calculates formatted confidence percentage
 *
 * @param confidence - Confidence value (0-1)
 * @returns Rounded percentage (0-100)
 */
export function calculateConfidencePercent(confidence: number): number {
  return Math.round(confidence * 100);
}

const EMPTY_VALUE = '(empty)';

/** What the field behind an AI answer contributes to reading it. */
export interface SuggestionField {
  fieldType?: string | null;
  allowedValues?: unknown;
}

/** An AI answer in words, cut to `maxLength`; the whole text is `formatFullSuggestionValue`. */
export function formatSuggestionValue(value: unknown, maxLength = 40, field?: SuggestionField): string {
  const text = formatFullSuggestionValue(value, field);
  return text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
}

export function formatFullSuggestionValue(value: unknown, field?: SuggestionField): string {
  return answerText(value, {field_type: field?.fieldType, allowed_values: field?.allowedValues}) ?? EMPTY_VALUE;
}

/**
 * The two proposal shapes that carry NO value to show, as one discriminated
 * outcome; `null` for an ordinary value. This is the ONE predicate the quiet
 * rendering, the copy choice, and the bulk-accept exclusion all key off — a
 * caller that recognized only one shape would reintroduce the loud
 * "(empty) · 0%" the quiet branch exists to prevent, and nothing would go red.
 *
 * · `'marker'` — a resolved `absent_reason` disposition (`{value:null,
 *   absent_reason}`): the affirmative "no information" / "not applicable" /
 *   "not evaluated" answer (ADR-0016 Phase 3, narrowed to the pure marker
 *   shape). Accepting it fills the coordinate.
 * · `'unmarked'` — a bare null with no marker: what the backend records when
 *   the field opts OUT of the marker (`allows_no_information = false`,
 *   migration 0062) or on a `status='ambiguous'` verdict. Stamping a marker on
 *   an opted-out field would fabricate an instrument answer (§IX), so the
 *   honest record is `{value: null}` plus its rationale — and the coordinate
 *   stays empty.
 *
 * An empty STRING is deliberately NEITHER: it is a genuine extracted value and
 * keeps the ordinary loud rendering, so a real value can never masquerade as an
 * abstention. That distinction survives only because
 * `valueSemantics.unwrapProposedValue` preserves the bare-null envelope instead of
 * collapsing it to ''; pass this a RAW `proposed_value` and it will not hold.
 */
export type ValuelessProposal = 'marker' | 'unmarked';

export function valuelessProposalKind(value: unknown): ValuelessProposal | null {
  if (valueAbsentReason(value) !== null) return 'marker';
  // A marker is an object, so the two branches are disjoint by construction.
  if (value === null || value === undefined) return 'unmarked';
  return null;
}

/** The AI looked and found nothing: a `no_information` marker, or a bare null where the field offers none. */
function foundNothing(value: unknown): boolean {
  return valuelessProposalKind(value) === 'unmarked' || valueAbsentReason(value) === 'no_information';
}

/**
 * What a review surface shows for a valueless AI proposal, or `null` for an
 * ordinary value. Finding nothing is said as what the AI did, never as an
 * answer; any other marker reads as its label ("Not applicable").
 */
export function valuelessProposalLabel(value: unknown): string | null {
  return foundNothing(value) ? t('extraction', 'aiFoundNothing') : absentReasonLabel(value);
}

/**
 * True while the AI found nothing for a question and this person has not
 * answered it: the questions to look up by hand. Reads the person's own value
 * only, so a count of these tells nobody about a colleague.
 */
export function needsLookAfterAI(suggestion: AISuggestion | undefined, ownValue: unknown): boolean {
  return !!suggestion && isSuggestionPending(suggestion) && foundNothing(suggestion.value) && isValueEmpty(ownValue);
}

/**
 * An AI answer awaiting a human decision. A question the AI found nothing for
 * holds no answer to review: `needsLookAfterAI` counts those apart.
 */
export function isActionable(suggestion: AISuggestion): boolean {
  return isSuggestionPending(suggestion) && !foundNothing(suggestion.value);
}

/** Count of `isActionable`: the header metric of both run screens. */
export function countActionableSuggestions(
  suggestions: Record<string, AISuggestion> | AISuggestion[],
): number {
  const list = Array.isArray(suggestions) ? suggestions : Object.values(suggestions);
  return list.filter(isActionable).length;
}

/**
 * Checks if a suggestion was accepted
 *
 * @param suggestion - Suggestion to check
 * @returns true if suggestion has status 'accepted'
 */
export function isSuggestionAccepted(suggestion: AISuggestion): boolean {
  return suggestion.status === 'accepted';
}

/**
 * Checks if a suggestion is pending
 *
 * @param suggestion - Suggestion to check
 * @returns true if suggestion has status 'pending'
 */
export function isSuggestionPending(suggestion: AISuggestion): boolean {
  return suggestion.status === 'pending';
}
