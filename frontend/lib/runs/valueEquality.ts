/**
 * Canonical value comparison for reviewer decisions and AI proposal versions.
 * `stableStringify` is the single source the agreement math
 * (useReviewerSummary) and the review popover's adoption chip both use — do
 * not fork it.
 */

import { isValueEmpty, toFormValue } from '@/lib/extraction/valueSemantics';

/**
 * Canonical JSON with object keys sorted recursively — matches the backend's
 * `json.dumps(value, sort_keys=True)` so the two agreement checks stay in lock
 * step (Phase B finding F1). Key order never affects equality; a differing
 * sibling key (e.g. `unit`) does.
 *
 * Caveat: JS has no int/float distinction, so `5` and `5.0` both stringify to
 * `"5"` here. Harmless: the server stores a whole number as an integer.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/**
 * True when a stored decision holds the same answer as a version or a draft.
 * The decision is a stored envelope and the other a form value, so both are
 * read by `toFormValue` first: comparing the raw shapes made an accepted number
 * with a unit never read as accepted. The form types a number as text and the
 * server stores the number, so "5" is 5. '' and null are the same emptiness: the
 * write path stores null for both, and a verbatim adoption of an empty version
 * must not read "Edited by".
 */
export function decisionMatchesVersion(
  decisionEnvelope: unknown,
  versionValue: unknown,
): boolean {
  if (decisionEnvelope === null || decisionEnvelope === undefined) return false;
  const a = toFormValue(decisionEnvelope);
  const b = toFormValue(versionValue);
  return stableStringify(blankAsNull(likeOther(a, b))) === stableStringify(blankAsNull(likeOther(b, a)));
}

/** `decisionMatchesVersion`, where nothing stored and nothing typed are the same answer. */
export const sameAnswer = (stored: unknown, shown: unknown): boolean =>
  isValueEmpty(stored) ? isValueEmpty(shown) : decisionMatchesVersion(stored, shown);

const blankAsNull = (value: unknown) => (value === '' ? null : value);

/** `value`, with a typed number read as one where `other` holds the number. */
function likeOther(value: unknown, other: unknown): unknown {
  if (isUnitValue(value) && isUnitValue(other)) return { ...value, value: likeOther(value.value, other.value) };
  return typeof other === 'number' && typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
}

const isUnitValue = (value: unknown): value is { value: unknown; unit: unknown } =>
  !!value && typeof value === 'object' && 'value' in value && 'unit' in value;
