/**
 * THE frontend emptiness + absent_reason predicate — the single source of truth
 * for "does this coordinate hold a value?", mirroring the backend oracle
 * `backend/app/services/value_semantics.py` 1:1. A shared cross-checked test
 * vector (`valueSemantics.test.ts` ⇔ `test_value_semantics.py`) keeps the two
 * implementations mechanically in lock-step, replacing the three open-coded
 * copies that used to drift.
 *
 * Empty ⇔ no resolved `absent_reason` marker AND, after peeling one `{value}`
 * envelope, the value is `null` / `undefined` / `''`, a multi-select with nothing
 * chosen and nothing typed, or "Other" with nothing typed in its box. Whitespace,
 * `0`, `false` and other dicts are filled.
 *
 * A coordinate may carry a coded disposition sibling
 * `{ value: null, absent_reason: <code> }` (ADR-0016) — the source is silent, or
 * the item is not applicable / not evaluated. A resolved marker counts as
 * **filled** even though the typed value stays `null`. The reason is validated
 * against the closed vocabulary, so a garbage code never counts.
 */

/**
 * The closed `absent_reason` vocabulary, defined once here (matching the backend
 * `AbsentReason` StrEnum) and kept in lock-step with it by the shared FE/BE test
 * vector. This is NOT hand-mirroring a *generated* type: the marker rides the
 * untyped `dict[str, Any]` value envelope, so no `AbsentReason` symbol appears
 * in `frontend/types/api/schema.d.ts`. A later phase that types the envelope
 * would let this import the generated enum instead.
 */
const ABSENT_REASON_CODES = ['no_information', 'not_applicable', 'not_evaluated'] as const;
const ABSENT_REASON_SET = new Set<string>(ABSENT_REASON_CODES);

/** Peel a single `{value: X}` envelope; a bare scalar / non-envelope dict / array is returned untouched. */
export function unwrapValueEnvelope(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    return (raw as { value: unknown }).value;
  }
  return raw;
}

/**
 * THE reader of a stored value envelope: what the form holds for it. Every
 * stored row goes through here (the caller's answers, published values, AI
 * proposals, consensus overrides), so nothing beside `value` is lost by one
 * reader and kept by another.
 *
 * - A number keeps its unit, `{value, unit}`. The server stores it flat, beside
 *   the value (`value_contract.py`); older rows hold it one envelope deeper.
 * - A disposition (ADR-0016) keeps its marker envelope, so accepting it puts the
 *   marker in the form.
 * - Anything else is the bare value, an "Other" answer with its text included.
 *   A markerless `{value: null}` stays NULL, never '': `valuelessProposalKind`
 *   tells an abstention from an empty text by it. Both write `{value: null}`.
 *
 * Siblings such as `verification` never reach the form. Reading a form value
 * again returns it unchanged.
 */
export function toFormValue(stored: unknown): unknown {
  const reason = valueAbsentReason(stored);
  if (reason !== null) return { value: null, absent_reason: reason };
  const outer = unwrapValueEnvelope(stored) ?? null;
  const value = unwrapValueEnvelope(outer) ?? null;
  const unit = unitOf(stored) ?? unitOf(outer);
  return unit === null ? value : { value, unit };
}

function unitOf(raw: unknown): string | null {
  const unit = raw && typeof raw === 'object' ? (raw as { unit?: unknown }).unit : null;
  return typeof unit === 'string' && unit !== '' ? unit : null;
}

/**
 * The coded disposition carried by `raw`, or `null`. Only a member of the closed
 * vocabulary counts — an absent, empty, or out-of-vocabulary reason yields `null`
 * (so a garbage code is never treated as a resolution).
 */
export function valueAbsentReason(raw: unknown): string | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'absent_reason' in raw) {
    const reason = (raw as { absent_reason: unknown }).absent_reason;
    if (typeof reason === 'string' && ABSENT_REASON_SET.has(reason)) {
      return reason;
    }
  }
  return null;
}

const isBlank = (item: unknown): boolean => item === null || item === undefined || item === '';

/** True when `raw` carries no information: no resolved marker, and after one peel nothing typed and nothing chosen. */
export function isValueEmpty(raw: unknown): boolean {
  if (valueAbsentReason(raw) !== null) return false;
  const value = unwrapValueEnvelope(raw);
  if (Array.isArray(value)) return value.every(isBlank);
  if (value && typeof value === 'object' && 'selected' in value) {
    const choice = value as { selected: unknown; other_text?: unknown; other_texts?: unknown };
    if (choice.selected === 'other') return isBlank(choice.other_text);
    const others = Array.isArray(choice.other_texts) ? choice.other_texts : [];
    return Array.isArray(choice.selected) && choice.selected.every(isBlank) && others.every(isBlank);
  }
  return isBlank(value);
}

/** True when a stored value counts as "filled" — a real value or a resolved marker. The inverse of `isValueEmpty`. */
export function isValueFilled(raw: unknown): boolean {
  return !isValueEmpty(raw);
}

/**
 * Shape a consensus manual-override payload so it is indistinguishable from
 * what `select_existing` would publish for the same logical value: one
 * `{value}` envelope around the form-shaped editor output, EXCEPT a resolved
 * disposition marker, which is already the flat envelope
 * `{ value: null, absent_reason }` and must not be double-wrapped (mirrors the
 * `useRunValues` write contract; an out-of-vocabulary reason is not a
 * marker and gets wrapped like any other object).
 */
export function toConsensusValueEnvelope(editorOutput: unknown): Record<string, unknown> {
  const reason = valueAbsentReason(editorOutput);
  if (reason !== null) return { value: null, absent_reason: reason };
  return { value: editorOutput };
}
