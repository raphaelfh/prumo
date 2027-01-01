import type { ExtractionField } from '@/types/extraction';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { coordKey, parseCoordKey } from '@/lib/runs/coord';

/**
 * Minimal projection of an entity type needed for progress computation.
 *
 * `is_required` is the template's own signal (it varies per template / per
 * user): a `cardinality='many'` entity with zero instances only blocks
 * completion when the template marks it required. Defaults to optional when
 * omitted, so a caller that doesn't thread it never over-counts.
 */
export interface ProgressEntityProjection {
  id: string;
  fields: ExtractionField[];
  is_required?: boolean;
}

export interface RequiredFieldProgress {
  completedFields: number;
  totalFields: number;
  completionPercentage: number;
  isComplete: boolean;
}

/**
 * THE canonical extraction-progress metric — the single source of truth for
 * "how much of the form is done", shared by the form header, the HITL article
 * list, the extraction table and the dashboard so the same article never shows
 * a different percentage in different views.
 *
 * Metric: count of `(instance × required_field)` coordinates that hold a
 * non-empty value, over a denominator of `Σ required_field_count ×
 * instanceCount` per entity type. Only **required** fields count (matches the
 * finalize gate, i.e. the user-facing definition of "complete"); optional
 * fields are ignored in both numerator and denominator.
 *
 * `instanceIdsByEntityType` (optional) supplies the TRUE instance set per
 * entity type. Callers with `cardinality='many'` entities (e.g. several
 * prediction models) MUST pass it: otherwise the denominator is derived only
 * from filled value keys and an article with 3 empty model instances + 1
 * filled reads 100% (regression #55). When omitted, the instance set is
 * derived from the value keys — the header's historical behaviour, preserved
 * unchanged because the form holds every instance's keys already.
 *
 * The set scopes BOTH sides: a value whose instance is not in it is skipped in
 * the numerator, so a caller measuring a SUBSET of the article (the nav rail's
 * nested section under one entry, an entry card's own subtree) can no longer
 * read another entry's filled values against its own slot count — which used to
 * push `completedFields` past `totalFields` and mark an empty section complete.
 * This also matches the finalize gate, which counts per EXISTING instance and
 * so never sees a value from an instance outside the set.
 *
 * When the authoritative set IS supplied, an entity type with **no instances**
 * contributes to the denominator only if the template marks it `is_required`:
 * an optional `cardinality='many'` entity (e.g. "Prediction Models" with
 * `is_required=false` and zero models added) — and its child sections — reach
 * 100% instead of stranding the form below the finalize gate (the "40%, can't
 * submit" bug); a required entity keeps a phantom slot so the form stays below
 * 100% until at least one instance is added. This is template-driven, so the
 * behaviour adapts to each user's template, not just CHARMS. The value-key
 * fallback keeps the historical phantom-1 so a not-yet-typed singleton is still
 * represented when no explicit set is available.
 *
 * `values` is keyed by `coordKey` → value (the shape the form and
 * both tables build).
 */
export function computeRequiredFieldProgress(
  values: Record<string, unknown>,
  entityTypes: ProgressEntityProjection[],
  instanceIdsByEntityType?: Map<string, Set<string>>,
): RequiredFieldProgress {
  const fieldToEntityType = new Map<string, string>();
  const requiredFieldIdsByEntityType = new Map<string, Set<string>>();
  for (const et of entityTypes) {
    const required = new Set<string>();
    for (const field of et.fields) {
      fieldToEntityType.set(field.id, et.id);
      if (field.is_required) required.add(field.id);
    }
    requiredFieldIdsByEntityType.set(et.id, required);
  }

  // Observed instances per entity type: prefer the explicit set (true count,
  // so empty cardinality='many' instances still count in the denominator);
  // else derive from filled value keys.
  //
  // The set is "authoritative" only when the caller passed it: then an entity
  // type absent from it genuinely has zero instances and contributes no
  // required-field slots. When derived from value keys we cannot tell "no
  // instance" from "instance with no values typed yet", so we keep the
  // phantom-1 fallback for that path.
  const authoritative = instanceIdsByEntityType !== undefined;
  let observedInstances: Map<string, Set<string>>;
  if (instanceIdsByEntityType) {
    observedInstances = instanceIdsByEntityType;
  } else {
    observedInstances = new Map<string, Set<string>>();
    for (const key of Object.keys(values)) {
      const { instanceId, fieldId } = parseCoordKey(key);
      const etId = fieldToEntityType.get(fieldId);
      if (!etId) continue;
      let set = observedInstances.get(etId);
      if (!set) {
        set = new Set();
        observedInstances.set(etId, set);
      }
      set.add(instanceId);
    }
  }

  let totalRequired = 0;
  for (const et of entityTypes) {
    const reqCount = requiredFieldIdsByEntityType.get(et.id)?.size ?? 0;
    if (reqCount === 0) continue;
    const observed = observedInstances.get(et.id)?.size;
    let instanceCount: number;
    if (observed !== undefined) {
      instanceCount = observed;
    } else if (authoritative) {
      // No instances: honor the template. A required entity keeps a phantom-1
      // (form stays below 100% until one is added); an optional entity (e.g.
      // CHARMS prediction models, is_required=false) contributes nothing.
      instanceCount = et.is_required ? 1 : 0;
    } else {
      // Value-key fallback: represent a not-yet-typed singleton.
      instanceCount = 1;
    }
    totalRequired += reqCount * instanceCount;
  }

  let completedRequired = 0;
  for (const [key, value] of Object.entries(values)) {
    // Emptiness via the shared oracle (peels the {value} envelope and honours a
    // resolved absent_reason marker) — so a marker coordinate counts as filled
    // and the metric can no longer drift from the finalize gate.
    if (isValueEmpty(value)) continue;
    const { instanceId, fieldId } = parseCoordKey(key);
    const etId = fieldToEntityType.get(fieldId);
    if (!etId) continue;
    if (!requiredFieldIdsByEntityType.get(etId)?.has(fieldId)) continue;
    // The authoritative set scopes the NUMERATOR too: a value belonging to an
    // instance outside it is another scope's progress, and counting it let a
    // section read complete while the entry on screen was empty. Only the
    // value-key fallback counts every key, because there the instance set IS
    // derived from these same keys — every one of them is in scope by
    // construction.
    if (authoritative && !observedInstances.get(etId)?.has(instanceId)) continue;
    completedRequired += 1;
  }

  const percentage =
    totalRequired > 0 ? Math.round((completedRequired / totalRequired) * 100) : 0;

  return {
    completedFields: completedRequired,
    totalFields: totalRequired,
    completionPercentage: percentage,
    isComplete: totalRequired > 0 && completedRequired >= totalRequired,
  };
}

export interface ProgressInstanceRow {
  id: string;
  entity_type_id: string;
}

export interface ProgressValueRow {
  instance_id: string;
  field_id: string;
  value: unknown;
}

/**
 * Article/row-level completion % for the list views and dashboard. The single
 * helper both extraction and QA article tables use, so the same article shows
 * the same percentage everywhere. Wraps `computeRequiredFieldProgress` with the
 * list-specific shortcuts:
 *
 * - no instances → 0%;
 * - templates with no required fields (e.g. some QA tools) fall back to
 *   instance-based progress so they don't flatline at 0%.
 *
 * Completion is field-completeness only — there is no per-instance status
 * (the legacy `extraction_instances.status` column was removed in HITL Phase 3).
 *
 * It builds the `coordKey`-keyed value map (unwrapping `{value}`
 * envelopes, treating empty as unfilled) and the true instance set per entity
 * type, so empty `cardinality='many'` instances still count in the denominator.
 */
export function computeRowProgress(
  instances: ProgressInstanceRow[],
  values: ProgressValueRow[],
  entityTypes: ProgressEntityProjection[],
): number {
  if (instances.length === 0) return 0;

  const hasRequired = entityTypes.some((et) => et.fields.some((f) => f.is_required));
  if (!hasRequired) {
    const filled = instances.filter((inst) =>
      values.some((v) => v.instance_id === inst.id),
    ).length;
    return Math.round((filled / instances.length) * 100);
  }

  return computeRequiredFieldProgress(valuesByCoord(values), entityTypes, entriesByType(instances))
    .completionPercentage;
}

/** The raw envelopes by `coordKey`: the shared oracle peels them, so an absent reason is not stripped first. */
export function valuesByCoord(values: readonly ProgressValueRow[]): Record<string, unknown> {
  return Object.fromEntries(values.map((v) => [coordKey(v.instance_id, v.field_id), v.value]));
}

/** The entries of a form by section, as `computeRequiredFieldProgress` takes them. */
export function entriesByType(instances: readonly ProgressInstanceRow[]): Map<string, Set<string>> {
  const byType = new Map<string, Set<string>>();
  for (const { id, entity_type_id } of instances) {
    const set = byType.get(entity_type_id);
    if (set) set.add(id);
    else byType.set(entity_type_id, new Set([id]));
  }
  return byType;
}
