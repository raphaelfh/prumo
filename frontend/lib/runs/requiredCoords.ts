/** What a run's form asks: the required coordinates, and the run's answers. */
import { isValueFilled } from '@/lib/extraction/valueSemantics';
import { coordKey } from '@/lib/runs/coord';
import type { RunDetailResponse } from '@/hooks/runs/types';

type Entries = ReadonlyArray<{ id: string; entity_type_id: string }>;
type Sections = ReadonlyArray<{ id: string; fields: ReadonlyArray<{ id: string; is_required: boolean }> }>;

/** `coordKey`s of every required field on the materialised form. */
export function requiredCoordKeys(
  instances: Entries,
  entityTypes: Sections,
): string[] {
  const keys: string[] = [];
  for (const inst of instances) {
    const et = entityTypes.find((e) => e.id === inst.entity_type_id);
    for (const f of et?.fields ?? []) {
      if (f.is_required) keys.push(coordKey(inst.id, f.id));
    }
  }
  return keys;
}

/**
 * The run's answers whoever gave them, by `coordKey`: the published value,
 * else a reviewer's latest. For reading the run as a whole (which questions are
 * still open, what the study type is), never for showing one person's answer.
 */
export function runAnswers(
  view: Pick<RunDetailResponse, 'decisions' | 'published_states'> | undefined,
): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  const byAge = [...(view?.decisions ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const latest = new Map(byAge.map((d) => [`${d.reviewer_id}/${coordKey(d.instance_id, d.field_id)}`, d]));
  for (const d of latest.values()) {
    if (d.decision !== 'reject' && isValueFilled(d.value)) answers[coordKey(d.instance_id, d.field_id)] = d.value;
  }
  for (const p of view?.published_states ?? []) {
    if (isValueFilled(p.value)) answers[coordKey(p.instance_id, p.field_id)] = p.value;
  }
  return answers;
}
