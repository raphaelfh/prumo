import type { ExtractionField } from '@/types/extraction';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { coordKey } from '@/lib/runs/coord';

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

export interface FormProgress {
  /** Answered questions, of those counted. */
  completed: number;
  total: number;
  percentage: number;
  /** The required questions alone, which Finish waits for. */
  requiredTotal: number;
  requiredLeft: number;
}

/**
 * THE progress of a form: the rail, the section headers, the entry cards and
 * the worklists ask here, so the same article never shows two percentages.
 *
 * A section counts its required questions, or all of them when none is
 * required: its answers then count for something, and a mixed section is done
 * when what is owed is there. One question counts once per entry. Filled means
 * filled by the shared oracle (`isValueEmpty`), as at the finalize gate.
 *
 * `entries` is the true set of entries by section: one without answers counts as
 * open, and a value of an entry outside the set (another entry's, when one is
 * measured) counts on neither side. A section absent from it has no entry and
 * counts nothing, unless the template requires the section, which then owes one.
 *
 * `values` is keyed by `coordKey`.
 */
export function computeProgress(
  values: Record<string, unknown>,
  entityTypes: ProgressEntityProjection[],
  entries: ReadonlyMap<string, ReadonlySet<string>>,
): FormProgress {
  let completed = 0;
  let total = 0;
  let requiredTotal = 0;
  let requiredLeft = 0;
  for (const et of entityTypes) {
    const ids = [...(entries.get(et.id) ?? [])];
    const entryCount = entries.has(et.id) || !et.is_required ? ids.length : 1;
    const required = et.fields.filter((f) => f.is_required);
    const counted = required.length > 0 ? required : et.fields;
    const asked = counted.length * entryCount;
    const answered = ids.reduce(
      (sum, id) => sum + counted.filter((f) => !isValueEmpty(values[coordKey(id, f.id)])).length, 0);
    total += asked;
    completed += answered;
    if (required.length > 0) {
      requiredTotal += asked;
      requiredLeft += asked - answered;
    }
  }
  return {
    completed,
    total,
    percentage: total > 0 ? Math.round((completed / total) * 100) : 0,
    requiredTotal,
    requiredLeft,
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

/** The percentage of one article in the worklists and the dashboard, from the rows the server sends. */
export function computeRowProgress(
  instances: ProgressInstanceRow[],
  values: ProgressValueRow[],
  entityTypes: ProgressEntityProjection[],
): number {
  if (instances.length === 0) return 0;
  return computeProgress(valuesByCoord(values), entityTypes, entriesByType(instances)).percentage;
}

/** The raw envelopes by `coordKey`: the shared oracle peels them, so an absent reason is not stripped first. */
export function valuesByCoord(values: readonly ProgressValueRow[]): Record<string, unknown> {
  return Object.fromEntries(values.map((v) => [coordKey(v.instance_id, v.field_id), v.value]));
}

/** The entries of a form by section, as `computeProgress` takes them. */
export function entriesByType(instances: readonly ProgressInstanceRow[]): Map<string, Set<string>> {
  const byType = new Map<string, Set<string>>();
  for (const { id, entity_type_id } of instances) {
    const set = byType.get(entity_type_id);
    if (set) set.add(id);
    else byType.set(entity_type_id, new Set([id]));
  }
  return byType;
}
