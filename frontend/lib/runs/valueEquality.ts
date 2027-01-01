/**
 * Canonical value comparison for reviewer decisions and AI proposal versions.
 * `stableStringify` is the single source the agreement math
 * (useReviewerSummary) and the review popover's adoption chip both use — do
 * not fork it.
 */

import { toFormValue } from '@/lib/extraction/valueSemantics';

/**
 * Canonical JSON with object keys sorted recursively — matches the backend's
 * `json.dumps(value, sort_keys=True)` so the two agreement checks stay in lock
 * step (Phase B finding F1). Key order never affects equality; a differing
 * sibling key (e.g. `unit`) does.
 *
 * Caveat: JS has no int/float distinction, so `5` and `5.0` both stringify to
 * `"5"` here while the backend keeps `5` vs `5.0`. Harmless in practice — form
 * values are stored as strings (`"5"`), never bare JSON numbers — so a numeric
 * mismatch would only arise from a non-form writer, which is out of scope.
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
 * with a unit never read as accepted. '' and null are the same emptiness: the
 * write path stores null for both, and a verbatim adoption of an empty version
 * must not read "Edited by".
 */
export function decisionMatchesVersion(
  decisionEnvelope: unknown,
  versionValue: unknown,
): boolean {
  if (decisionEnvelope === null || decisionEnvelope === undefined) return false;
  const form = (raw: unknown) => {
    const value = toFormValue(raw);
    return stableStringify(value === '' ? null : value);
  };
  return form(decisionEnvelope) === form(versionValue);
}
