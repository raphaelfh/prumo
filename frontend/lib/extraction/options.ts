/**
 * Mirrors backend `normalize_options` (`backend/app/llm/claim_value.py`): the
 * one client-side reader of option shapes. Frozen snapshots and PostgREST
 * reads may still carry `string[]` or `{options: [...]}`.
 */
import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

export type OptionItem = components['schemas']['OptionItem'];

function isScalar(v: unknown): v is string | number {
  return (typeof v === 'string' && v !== '') || typeof v === 'number';
}

function toOptionItem(item: unknown): OptionItem | null {
  if (typeof item === 'string') {
    return item.trim() ? {value: item, label: item} : null;
  }
  if (!item || typeof item !== 'object') return null;
  const {value, label} = item as {value?: unknown; label?: unknown};
  if (isScalar(value)) {
    return {value: String(value), label: label ? String(label) : String(value)};
  }
  if (isScalar(label)) return {value: String(label), label: String(label)};
  return null;
}

/** Any stored `allowed_values` shape → `{value, label}[]`; junk items are skipped, order kept. */
export function normalizeOptions(allowedValues: unknown): OptionItem[] {
  const raw =
    allowedValues && typeof allowedValues === 'object' && !Array.isArray(allowedValues) && 'options' in allowedValues
      ? (allowedValues as {options?: unknown}).options
      : allowedValues;
  if (!Array.isArray(raw)) return [];
  return raw.map(toOptionItem).filter((o): o is OptionItem => o !== null);
}

/**
 * Tools cloned before the signaling answers had labels store them as bare
 * letters, so the letter is also what a reader saw.
 */
const SIGNALING_ANSWER_KEY = {
  y: 'yes',
  py: 'answerProbablyYes',
  pn: 'answerProbablyNo',
  n: 'no',
  ni: 'answerNoInformation',
} as const;

/** A signaling answer given as its bare letter, in words; any other text as it is. */
export function signalingAnswerWords(answer: string): string {
  const key = SIGNALING_ANSWER_KEY[answer.trim().toLowerCase() as keyof typeof SIGNALING_ANSWER_KEY];
  return key ? t('extraction', key) : answer;
}

/**
 * The options as a reader sees them: an unlabeled signaling scale (it offers
 * both Y and N) is spelled out. Display only: `value` is what gets stored, and
 * the questionnaire editor keeps reading the stored labels (`normalizeOptions`).
 * Mirrors backend `readable_options`, which the exports read.
 */
export function readableOptions(allowedValues: unknown): OptionItem[] {
  const options = normalizeOptions(allowedValues);
  const codes = new Set(options.map((o) => o.value.trim().toLowerCase()));
  if (!codes.has('y') || !codes.has('n')) return options;
  return options.map((o) => ({value: o.value, label: o.label === o.value ? signalingAnswerWords(o.value) : o.label}));
}

/**
 * A scale with its own "Unclear" answer already says "cannot tell", so "Not
 * reported" is not offered beside it. Mirrors backend `is_uncertainty_scale`.
 */
export function isUncertaintyScale(allowedValues: unknown): boolean {
  return normalizeOptions(allowedValues).some((o) => o.value.trim().toLowerCase() === 'unclear');
}

/** Option code → the words a reader sees. */
export function optionLabelMap(allowedValues: unknown): Map<string, string> {
  return new Map(readableOptions(allowedValues).map((o) => [o.value, o.label]));
}
