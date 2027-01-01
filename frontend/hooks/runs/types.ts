/**
 * Shared types for /api/v1/runs hooks (extraction-centric HITL flow).
 *
 * These mirror the FastAPI schemas in backend/app/schemas/extraction_run.py.
 */

import type {components} from '@/types/api/schema';
import type {OptionItem} from '@/lib/extraction/options';

export interface CreateConsensusRequest {
  instance_id: string;
  field_id: string;
  mode: "select_existing" | "manual_override";
  selected_decision_id?: string | null;
  value?: Record<string, unknown> | null;
  rationale?: string | null;
}

export interface AdvanceStageRequest {
  target_stage:
    | "pending"
    | "extract"
    | "consensus"
    | "finalized"
    | "cancelled";
}

export type PublishRequest = components['schemas']['PublishRequest'];

export interface MarkReadyRequest {
  ready: boolean;
}

export interface RunReadyStateResponse {
  ready_count: number;
  reviewer_count: number;
  /** Blind-gated (ADR-0012): only the caller's own entry unless unblinded —
   * enough for the self-check; the counts stay aggregate. */
  reviewers_ready: string[];
}

interface ProposalRecordResponse {
  id: string;
  run_id: string;
  instance_id: string;
  field_id: string;
  source: string;
  source_user_id: string | null;
  proposed_value: Record<string, unknown>;
  confidence_score: number | null;
  rationale: string | null;
  created_at: string;
}

export interface ReviewerDecisionResponse {
  id: string;
  run_id: string;
  instance_id: string;
  field_id: string;
  reviewer_id: string;
  decision: string;
  proposal_record_id: string | null;
  value: Record<string, unknown> | null;
  rationale: string | null;
  created_at: string;
}

interface ConsensusDecisionResponse {
  id: string;
  run_id: string;
  instance_id: string;
  field_id: string;
  consensus_user_id: string;
  mode: string;
  selected_decision_id: string | null;
  value: Record<string, unknown> | null;
  rationale: string | null;
  created_at: string;
}

export interface PublishedStateResponse {
  id: string;
  run_id: string;
  instance_id: string;
  field_id: string;
  value: Record<string, unknown>;
  published_at: string;
  published_by: string;
  version: number;
}

export interface ConsensusResultResponse {
  consensus: ConsensusDecisionResponse;
  published: PublishedStateResponse;
}

export interface RunSummaryResponse {
  id: string;
  project_id: string;
  article_id: string;
  template_id: string;
  kind: string;
  version_id: string;
  stage: string;
  status: string;
  hitl_config_snapshot: Record<string, unknown>;
  parameters: Record<string, unknown>;
  results: Record<string, unknown>;
  created_at: string;
}

export interface ApproveFinalizeResponse {
  run: RunSummaryResponse;
  published_count: number;
}

export interface RunDetailResponse {
  run: RunSummaryResponse;
  proposals: ProposalRecordResponse[];
  decisions: ReviewerDecisionResponse[];
  consensus_decisions: ConsensusDecisionResponse[];
  published_states: PublishedStateResponse[];
  /** Effective unblind for this caller on this run (consensus auto-reveal for
   * arbitrators / finalized / can_see_peers). Drives the compare surface.
   * Optional in the type only so test fixtures need not construct it — the
   * backend always sends it; consumers default with `?? false` / `|| ...`. */
  peers_revealed?: boolean;
}

export interface RunViewFieldResponse {
  id: string;
  name: string;
  label: string;
  description: string | null;
  field_type: string;
  is_required: boolean;
  validation_schema: unknown | null;
  allowed_values: OptionItem[] | null;
  unit: string | null;
  allowed_units: unknown | null;
  sort_order: number;
  llm_description: string | null;
  allow_other: boolean;
  other_label: string | null;
  other_placeholder: string | null;
  /** ADR-0016 per-field disposition flags — gate the marker buttons in
   * FieldInput. `allows_no_information` defaults TRUE server-side (0062);
   * a pre-0062 snapshot omits it, which means the marker was available. */
  allows_not_applicable: boolean;
  allows_not_evaluated: boolean;
  allows_no_information?: boolean;
  /** 0059: the field identifying one entry of a repeating section — read off
   * the pinned snapshot, like the backend's re-run gate. The backend always
   * serializes it; optional here so hand-written fixtures stay valid (absent
   * reads as "not the key", the same default the schema carries). */
  is_entity_key?: boolean;
}

interface RunViewEntityType {
  id: string;
  name: string;
  label: string;
  description: string | null;
  parent_entity_type_id: string | null;
  cardinality: string;
  sort_order: number;
  is_required: boolean;
  /** Repeating-group entry noun (B-8) — null on non-containers and on
   * pre-B-8 snapshots; the backend serializes the key unconditionally. */
  entry_label: string | null;
  fields: RunViewFieldResponse[];
}

export interface RunViewCurrentValue {
  instance_id: string;
  field_id: string;
  value: Record<string, unknown> | null;
  decision: string;
}

interface RunViewInstanceResponse {
  id: string;
  entity_type_id: string;
  parent_instance_id: string | null;
  label: string;
  sort_order: number;
  metadata: Record<string, unknown>;
  project_id: string;
  article_id: string | null;
  template_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface RunViewResponse extends RunDetailResponse {
  entity_types: RunViewEntityType[];
  current_values: RunViewCurrentValue[];
  instances: RunViewInstanceResponse[];
  /** Whom the run waits for (`reviewer_count`) and who of them finished, as the
   * caller may know it (ADR-0012; advisory). Optional in the type only so
   * fixtures need not construct it; the backend always sends it. */
  ready_count?: number;
  reviewer_count?: number;
  reviewers_ready?: string[];
  /** Whether others work, or worked, on this article. Null: not for the caller to know. */
  others?: components['schemas']['RunViewResponse']['others'];
  /** Removed as a duplicate: where the review goes on, and whether this one still takes answers. */
  removed_duplicate?: components['schemas']['RunViewRemovedDuplicate'] | null;
  /** Scope rules frozen in the run's pinned template version (QA runs only);
   * the QA screen's out-of-scope badges read these, never the live template. */
  scope_rules?: Record<string, unknown> | null;
  /** Computed judgments from the template's derivation spec. Entries with a
   * `target_field_id` are RECOMMENDATIONS (the derived default for that
   * assessor-owned stored field, paired with `rationale_field_id`); entries
   * without one are computed OVERALLS (paired Step-4 narrative via
   * `summary_field_id`). Empty for templates with no spec. `value` is null
   * when the inputs are incomplete; `inputs` is the per-input breakdown —
   * `value` is the display (raw answer for signaling rows), `contribution`
   * the Low/High/Unclear the rule consumed (highlight/color by it only), and
   * `state` — set on a row that contributed nothing — says why. On a
   * collapse-group row it is `"unreported"` (the study never reported that
   * performance type) or `"in-progress"` (half-answered); a group has no
   * stored answer, so `value` is null there and `state` is the only thing
   * separating a finished assessment from an unfinished one. `"out-of-scope"`
   * is the third value and the only one a PLAIN row carries: the template's
   * scope rules took that section out of play for this study type. It
   * outranks the other two — render it as "Not applicable", never as
   * unfinished work.
   *
   * `rationale_required` is the server's verdict that the STORED judgment
   * overrides `value` with an empty `rationale_field_id` — the same rule,
   * from the same code, that refuses the finalize with a 400. Render it;
   * never recompute it, or the screen and the refusal will disagree. */
  derived_judgments?: {
    id: string;
    label: string;
    value: string | null;
    rationale_required: boolean;
    inputs?: {
      label: string;
      value: string | null;
      contribution?: string | null;
      state?: string | null;
    }[];
    target_entity_type_id?: string | null;
    target_field_id?: string | null;
    rationale_field_id?: string | null;
    summary_field_id?: string | null;
  }[];
  /** The template-level ✨ instruction this run is PINNED to, read through the
   * same helper the AI prompts call — so the screen can never show a text the
   * model did not get. Null when the pinned version declares none. */
  general_instructions?: string | null;
  /** The project's review question this run is PINNED to (null before the
   * first AI call, or when the review says nothing). */
  review_question: string | null;
  /** Protocol revision the pinned question was built from; null when nothing
   * is pinned yet or the pin predates revisions. */
  review_question_revision: number | null;
  /** The project's protocol revision now. */
  project_protocol_revision: number | null;
  /** The protocol moved since this run pinned its review question. */
  review_question_drift: boolean;
}

/**
 * TanStack Query key factory for run-scoped data.
 */
export const runsKeys = {
  all: ["runs"] as const,
  detail: (runId: string) => ["runs", runId] as const,
  reviewers: (runId: string) => ["runs", runId, "reviewers"] as const,
  disabled: ["runs", "disabled"] as const,
  noRunReviewers: ["runs", "no-run", "reviewers"] as const,
};
