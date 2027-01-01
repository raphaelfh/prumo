import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useReviewerSummary } from "@/hooks/runs/useReviewerSummary";
import type {
  ReviewerDecisionResponse,
  RunDetailResponse,
} from "@/hooks/runs/types";

function decision(
  partial: Partial<ReviewerDecisionResponse>,
): ReviewerDecisionResponse {
  return {
    id: partial.id ?? "dec-x",
    run_id: "run-1",
    instance_id: partial.instance_id ?? "inst-1",
    field_id: partial.field_id ?? "field-1",
    reviewer_id: partial.reviewer_id ?? "user-a",
    decision: partial.decision ?? "edit",
    proposal_record_id: null,
    value: partial.value ?? null,
    rationale: null,
    created_at: partial.created_at ?? "2026-04-28T10:00:00Z",
  };
}

function runDetail(
  overrides: Partial<RunDetailResponse> & {
    decisions: ReviewerDecisionResponse[];
  },
): RunDetailResponse {
  return {
    run: {
      id: "run-1",
      project_id: "p1",
      article_id: "a1",
      template_id: "t1",
      kind: "extraction",
      version_id: "v1",
      stage: "review",
      status: "running",
      hitl_config_snapshot: {},
      parameters: {},
      results: {},
      created_at: "2026-04-28T09:00:00Z",
      created_by: "user-a",
      ...(overrides.run ?? {}),
    },
    proposals: overrides.proposals ?? [],
    decisions: overrides.decisions,
    consensus_decisions: overrides.consensus_decisions ?? [],
    published_states: overrides.published_states ?? [],
  };
}

describe("useReviewerSummary", () => {
  it("returns the empty default for a null runDetail", () => {
    const { result } = renderHook(() => useReviewerSummary(null));
    expect(result.current.reviewers).toEqual([]);
    expect(result.current.divergentCoords.size).toBe(0);
    expect(result.current.touchedCoords.size).toBe(0);
  });

  it("counts distinct reviewers regardless of how many decisions each made", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "X" },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              value: { value: "Y" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "X" },
            }),
          ],
        }),
      ),
    );
    expect(new Set(result.current.reviewers)).toEqual(
      new Set(["user-a", "user-b"]),
    );
  });

  it("treats append-only decision history as latest-wins per (reviewer, coord)", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              id: "older",
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "old" },
              created_at: "2026-04-28T09:00:00Z",
            }),
            decision({
              id: "newer",
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "new" },
              created_at: "2026-04-28T10:00:00Z",
            }),
          ],
        }),
      ),
    );
    const current = result.current.currentDecisions.get("i1_f1");
    expect(current?.id).toBe("newer");
  });

  it("flags coords as divergent when reviewers disagree on value", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "Yes" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "No" },
            }),
            // Same coord, both agree → not divergent.
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              value: { value: "Yes" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f2",
              value: { value: "Yes" },
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_f1")).toBe(true);
    expect(result.current.divergentCoords.has("i1_f2")).toBe(false);
  });

  it("compares the full value envelope: a differing unit is divergence, an identical envelope is agreement", () => {
    // Phase B (decision G): agreement is decided on the whole stored value, not
    // the unit-stripped scalar. `5 mg` vs `5 g` agree on the number but differ
    // on the unit → divergence; the same full envelope from both → agreement.
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "5", unit: "mg" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "5", unit: "g" },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              value: { value: "5", unit: "mg" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f2",
              value: { value: "5", unit: "mg" },
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_f1")).toBe(true);
    expect(result.current.divergentCoords.has("i1_f2")).toBe(false);
  });

  it("keys marker agreement/divergence on the absent_reason code (regression guard)", () => {
    // ADR-0016 Phase 4: agreement compares the full envelope, so two reviewers on
    // the SAME absent_reason code agree, DIFFERENT codes diverge, and a marker vs
    // a substantive value diverge. Guards against a future "peel then compare"
    // regression that would collapse distinct codes to the same null.
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "same",
              value: { value: null, absent_reason: "no_information" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "same",
              value: { value: null, absent_reason: "no_information" },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "diff",
              value: { value: null, absent_reason: "no_information" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "diff",
              value: { value: null, absent_reason: "not_applicable" },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "mv",
              value: { value: null, absent_reason: "no_information" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "mv",
              value: { value: "Yes" },
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_same")).toBe(false);
    expect(result.current.divergentCoords.has("i1_diff")).toBe(true);
    expect(result.current.divergentCoords.has("i1_mv")).toBe(true);
  });

  it("production-fidelity: real double-wrapped form shape diverges on unit, agrees when identical", () => {
    // The form stores unit values double-wrapped: useAutoSaveProposals builds
    // {value, unit}, then useRunValues' writer wraps again → decision.value =
    // {value: {value, unit}} (hooks/runs/useRunValues.ts). Confirm decisionsAgree
    // (via divergentCoords) handles that real shape: unit differs → divergence;
    // identical double-wrapped envelope → agreement.
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: { value: "5", unit: "mg" } },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              value: { value: { value: "5", unit: "g" } },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              value: { value: { value: "5", unit: "mg" } },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f2",
              value: { value: { value: "5", unit: "mg" } },
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_f1")).toBe(true);
    expect(result.current.divergentCoords.has("i1_f2")).toBe(false);
  });

  it("ignores object key order when comparing envelopes (canonical, matches backend sort_keys)", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              value: { value: "5", unit: "mg" },
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              value: { unit: "mg", value: "5" },
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_f1")).toBe(false);
  });

  it("treats reject as not equal to a positive value but equal to another reject", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              decision: "reject",
              value: null,
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f1",
              decision: "edit",
              value: { value: "X" },
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              decision: "reject",
              value: null,
            }),
            decision({
              reviewer_id: "user-b",
              instance_id: "i1",
              field_id: "f2",
              decision: "reject",
              value: null,
            }),
          ],
        }),
      ),
    );
    expect(result.current.divergentCoords.has("i1_f1")).toBe(true);
    expect(result.current.divergentCoords.has("i1_f2")).toBe(false);
  });

  it("includes reject coords in touched but not in filled", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f1",
              decision: "reject",
              value: null,
            }),
            decision({
              reviewer_id: "user-a",
              instance_id: "i1",
              field_id: "f2",
              decision: "edit",
              value: { value: "X" },
            }),
          ],
        }),
      ),
    );
    expect(result.current.touchedCoords.has("i1_f1")).toBe(true);
    expect(result.current.filledCoords.has("i1_f1")).toBe(false);
    expect(result.current.touchedCoords.has("i1_f2")).toBe(true);
    expect(result.current.filledCoords.has("i1_f2")).toBe(true);
  });

  it("a cleared answer is no answer: it fills nothing and disagrees with nobody", () => {
    const { result } = renderHook(() =>
      useReviewerSummary(
        runDetail({
          decisions: [
            decision({ id: "d1", reviewer_id: "user-a", value: { value: null } }),
            decision({ id: "d2", reviewer_id: "user-b", value: { value: "x" } }),
            decision({ id: "d3", reviewer_id: "user-a", field_id: "field-2", value: { value: null } }),
          ],
        }),
      ),
    );
    expect(result.current.reviewers).toHaveLength(2);
    expect(result.current.divergentCoords.size).toBe(0);
    expect([...result.current.filledCoords]).toEqual(["inst-1_field-1"]);
    expect(result.current.decisionsByCoord.get("inst-1_field-1")).toHaveLength(1);
  });
});
