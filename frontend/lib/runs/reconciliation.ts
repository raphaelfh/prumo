/**
 * Where each (instance, field) coord of a consensus run stands. A coord has
 * exactly one status, in strict precedence order:
 * resolved > conflict > required gap > single filler > agreed.
 * Pure — no fetching. Inputs derive from useReviewerSummary + the run's
 * template (required coords) + published_states.
 *
 * Every number about a consensus run (the header's "N to resolve", the table's
 * tabs, the reason a gated Approve gives, the question before publishing) is
 * read from here, so two of them cannot disagree.
 */

import { coordKey } from '@/lib/runs/coord';

export type CoordStatus =
  | 'conflict'
  | 'required_gap'
  | 'single_filler'
  | 'agreed'
  | 'resolved';

/**
 * Structural shape of a consensus decision — satisfied by
 * `ConsensusDecisionResponse` without importing hook types into lib/
 * (keeps the layering one-way: lib never depends on hooks/components).
 */
interface ConsensusDecisionLike {
  id: string;
  instance_id: string;
  field_id: string;
  created_at: string;
  mode: string;
  selected_decision_id?: string | null;
  rationale?: string | null;
}

/** How a question was settled. `value` is the answer that will be published, whoever gave it. */
export interface SettledAnswer extends ConsensusDecisionLike {
  value: unknown;
}

/**
 * The newest consensus decision per coord (append-only aggregate ⇒ max created_at), each with the
 * value it put in the published state: a decision that chose a reviewer's answer holds none itself.
 */
export function settledAnswers(
  decisions: readonly ConsensusDecisionLike[],
  published: ReadonlyMap<string, unknown>,
): Map<string, SettledAnswer> {
  const settled = new Map<string, SettledAnswer>();
  for (const decision of decisions) {
    const key = coordKey(decision.instance_id, decision.field_id);
    const prev = settled.get(key);
    if (!prev || prev.created_at < decision.created_at) settled.set(key, { ...decision, value: published.get(key) });
  }
  return settled;
}

/** What is published so far, by `coordKey`. */
export const publishedByCoord = (
  states: readonly { instance_id: string; field_id: string; value: unknown }[],
): Map<string, unknown> => new Map(states.map((p) => [coordKey(p.instance_id, p.field_id), p.value]));

export interface ConsensusResolutionView {
  resolvedByCoord: Map<string, SettledAnswer>;
  statusByCoord: Map<string, CoordStatus>;
  /** Reviewers gave different answers and nobody settled it. */
  conflictCount: number;
  /** Required, and nobody gave an answer. */
  requiredGapCount: number;
  /** Conflicts and required gaps: what stands between the run and publishing. */
  needsAttentionCount: number;
  /** One person answered, and nobody else. Publishable. */
  singleFillerCount: number;
  resolvedCount: number;
}

export function deriveConsensusResolution(p: {
  consensusDecisions: readonly ConsensusDecisionLike[];
  /** What is published so far, by `coordKey`. */
  published: ReadonlyMap<string, unknown>;
  /** coordKeys with >=2 materially different reviewer values. */
  divergentCoords: ReadonlySet<string>;
  /** coordKey -> number of distinct reviewer decisions on that coord. */
  decisionCountByCoord: ReadonlyMap<string, number>;
  /** Every coordKey that must hold an answer before publishing. */
  requiredCoords: readonly string[];
}): ConsensusResolutionView {
  const statusByCoord = new Map<string, CoordStatus>();
  for (const [coord, count] of p.decisionCountByCoord) {
    statusByCoord.set(coord, count === 1 ? 'single_filler' : 'agreed');
  }
  // Completeness is the RUN's, never the caller's form: an arbitrator who
  // resolved a required field by adopting a peer's value has nothing in their
  // own decisions, yet the run is complete. Mirrors the backend gate
  // (`_filled_coords`: published ∪ every reviewer's answer).
  for (const coord of p.requiredCoords) {
    if (!p.decisionCountByCoord.has(coord) && !p.published.has(coord)) statusByCoord.set(coord, 'required_gap');
  }
  for (const coord of p.divergentCoords) statusByCoord.set(coord, 'conflict');

  const resolvedByCoord = settledAnswers(p.consensusDecisions, p.published);
  for (const key of resolvedByCoord.keys()) statusByCoord.set(key, 'resolved');

  const count = (status: CoordStatus) => [...statusByCoord.values()].filter((s) => s === status).length;
  const conflictCount = count('conflict');
  const requiredGapCount = count('required_gap');
  return {
    resolvedByCoord,
    statusByCoord,
    conflictCount,
    requiredGapCount,
    needsAttentionCount: conflictCount + requiredGapCount,
    singleFillerCount: count('single_filler'),
    resolvedCount: resolvedByCoord.size,
  };
}
