import { extractValueFromDb } from '@/lib/validations/selectOther';
import {
  unwrapValueEnvelope,
  valueAbsentReason,
} from '@/lib/extraction/valueSemantics';
import type {
  PublishedStateResponse,
  RunViewCurrentValue,
  RunViewResponse,
} from '@/hooks/runs/types';
import { coordKey } from '@/lib/runs/coord';

/**
 * The generic envelope → form-value peel, applied to every NON-marker row by
 * `envelopeRowToFieldValue` (its only caller): peel the outer envelope, sniff
 * the double-wrapped unit ({value:{value,unit}} — the only unit shape writers
 * produce), normalize via extractValueFromDb. Module-private: callers hydrate
 * through `envelopeRowToFieldValue` (or the map builders) so a marker envelope
 * is preserved instead of collapsed — routing a row straight through here would
 * flatten `{value:null, absent_reason}` to null.
 */
function envelopeToFieldValue(raw: unknown): unknown {
  const unwrapped = unwrapValueEnvelope(raw) ?? null;
  const unit =
    typeof unwrapped === 'object' && unwrapped !== null && 'unit' in unwrapped
      ? ((unwrapped as { unit: string | null }).unit ?? null)
      : null;
  return extractValueFromDb({ value: unwrapped, unit });
}

/** The shared per-row conversion: marker envelopes (`{value: null,
 *  absent_reason}`) verbatim — FieldInput derives the disposition label from
 *  the raw envelope, and the generic peel would collapse the marker to null —
 *  everything else through `envelopeToFieldValue`. */
function envelopeRowToFieldValue(raw: unknown): unknown {
  return valueAbsentReason(raw) !== null ? raw : envelopeToFieldValue(raw);
}

/**
 * Resolve `runDetail.published_states` into the `coordKey`-keyed
 * values map both session forms consume (spec 2026-07-02 D3). Published-only,
 * no reviewer-state fallback: a coord without a published row stays absent.
 */
export function publishedStatesToValuesMap(
  rows: readonly PublishedStateResponse[] | undefined,
): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const row of rows ?? []) {
    map[coordKey(row.instance_id, row.field_id)] = envelopeRowToFieldValue(row.value);
  }
  return map;
}

/**
 * Resolve `runDetail.current_values` (the caller-scoped decision/proposal
 * resolution, D8) into the `coordKey`-keyed values map — the QA
 * screen hydrates AND baselines its autosave from this one map so a hydrated
 * coord is never re-POSTed on mount. Same envelope contract as
 * `publishedStatesToValuesMap`: marker envelopes preserved verbatim, `reject`
 * rows skipped (the audit row stays; the form coord clears).
 */
export function currentValuesToValuesMap(
  rows: readonly RunViewCurrentValue[] | undefined,
): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const row of rows ?? []) {
    if (row.decision === 'reject') continue;
    map[coordKey(row.instance_id, row.field_id)] = envelopeRowToFieldValue(row.value);
  }
  return map;
}

/**
 * What a reopened article had published, by `coordKey`: reopening copies each
 * published value into the new run as a `system` proposal. It is shown beside
 * the field and is nobody's answer until a reviewer keeps it. A value whose
 * question left the form since (the revision pins today's version) is left out:
 * nobody could see what they keep.
 */
export function publishedBeforeMap(
  view: Pick<RunViewResponse, 'proposals' | 'entity_types'>,
): Record<string, unknown> {
  const asked = new Set(view.entity_types.flatMap((section) => section.fields.map((field) => field.id)));
  const map: Record<string, unknown> = {};
  for (const row of view.proposals) {
    if (row.source !== 'system' || !asked.has(row.field_id)) continue;
    map[coordKey(row.instance_id, row.field_id)] = envelopeRowToFieldValue(row.proposed_value);
  }
  return map;
}
