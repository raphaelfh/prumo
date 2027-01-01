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
export interface ResolvedConsensusLike {
  instance_id: string;
  field_id: string;
  created_at: string;
  mode: string;
  selected_decision_id?: string | null;
  value: unknown;
  rationale?: string | null;
}

export interface ConsensusResolutionView {
  /** Newest consensus decision per coord (append-only aggregate ⇒ max created_at). */
  resolvedByCoord: Map<string, ResolvedConsensusLike>;
  statusByCoord: Map<string, CoordStatus>;
  /** Reviewers gave different answers and nobody settled it. */
  conflictCount: number;
  /** Required, and nobody gave an answer. */
  requiredGapCount: number;
  /** Conflicts and required gaps: what stands between the run and publishing. */
  needsAttentionCount: number;
  /** One reviewer answered and another who took part did not. Publishable. */
  singleFillerCount: number;
  resolvedCount: number;
}

export function deriveConsensusResolution(p: {
  consensusDecisions: readonly ResolvedConsensusLike[];
  /** coordKeys already carrying a published state. */
  publishedCoords: ReadonlySet<string>;
  /** coordKeys with >=2 materially different reviewer values. */
  divergentCoords: ReadonlySet<string>;
  /** coordKey -> number of distinct reviewer decisions on that coord. */
  decisionCountByCoord: ReadonlyMap<string, number>;
  /** Distinct reviewers who submitted any decision on the run. */
  participantCount: number;
  /** Every coordKey that must hold an answer before publishing. */
  requiredCoords: readonly string[];
}): ConsensusResolutionView {
  const statusByCoord = new Map<string, CoordStatus>();
  for (const [coord, count] of p.decisionCountByCoord) {
    statusByCoord.set(coord, p.participantCount >= 2 && count < p.participantCount ? 'single_filler' : 'agreed');
  }
  // Completeness is the RUN's, never the caller's form: an arbitrator who
  // resolved a required field by adopting a peer's value has nothing in their
  // own decisions, yet the run is complete. Mirrors the backend gate
  // (`_filled_coords`: published ∪ every reviewer's answer).
  for (const coord of p.requiredCoords) {
    if (!p.decisionCountByCoord.has(coord) && !p.publishedCoords.has(coord)) statusByCoord.set(coord, 'required_gap');
  }
  for (const coord of p.divergentCoords) statusByCoord.set(coord, 'conflict');

  // Newest consensus decision wins per coord (the aggregate can carry more than
  // one if an arbitrator re-resolved a field).
  const resolvedByCoord = new Map<string, ResolvedConsensusLike>();
  for (const c of p.consensusDecisions) {
    const key = coordKey(c.instance_id, c.field_id);
    const prev = resolvedByCoord.get(key);
    if (!prev || prev.created_at < c.created_at) resolvedByCoord.set(key, c);
    statusByCoord.set(key, 'resolved');
  }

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
