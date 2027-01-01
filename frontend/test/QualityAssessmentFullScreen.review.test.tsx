/**
 * QualityAssessmentFullScreen — the review surface: rendering, the blind-reveal
 * stage guards, and the consensus dead affordances (D6).
 *
 * Split out of the original single suite, which sat at exactly its file-size
 * baseline cap and could not take another assertion.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `vi.mock` is hoisted PER MODULE, so every suite that renders this page must
// declare the full set itself. Only the factory BODIES are shared — pulled in
// with `await import`, the one form that is safe against that hoisting.
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  Toaster: () => null,
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ userId: "qa-test-reviewer-id" }),
}));

// The page's AI kickoff gate reads the project role: a reviewer may run AI.
vi.mock("@/hooks/useProjectMemberRole", () => ({
  useProjectMemberRole: () => ({ role: "reviewer", isManager: false, loading: false }),
}));

// SectionAIExtractButton's useSectionExtraction reads the signed-in user from
// AuthContext; the harness has no real AuthProvider.
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "qa-test-reviewer-id" }, session: null, loading: false }),
}));

vi.mock("@/hooks/shared/useComparisonPermissions", () => ({
  useComparisonPermissions: vi.fn(),
}));

const tablesFixture = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("@/integrations/supabase/client", async () => {
  const { makeSupabaseClientMock } = await import("./helpers/runScreenFixtures");
  return { supabase: makeSupabaseClientMock({ tables: tablesFixture, userId: "qa-test-reviewer-id" }) };
});

// The PDF viewer pulls in worker/canvas globals (pdfjs/DOMMatrix) not worth
// wiring for a unit test — stub the component but keep the REAL (engine-free)
// store wiring from the `core` subpath, or `subscribeReaderLocate` is undefined
// and the page TypeErrors at render.
vi.mock("@prumo/pdf-viewer", async () => {
  const core =
    await vi.importActual<typeof import("@/pdf-viewer/core")>("@/pdf-viewer/core");
  return {
    PrumoPdfViewer: () => <div data-testid="qa-pdf-viewer-stub">PDF</div>,
    articleFileSourceFromStorageKey: (storageKey: string) => ({
      kind: "lazy" as const,
      load: async () => ({ kind: "url" as const, url: `stub://${storageKey}` }),
    }),
    createViewerStore: core.createViewerStore,
    subscribeReaderLocate: core.subscribeReaderLocate,
  };
});

vi.mock("@/integrations/api", async () => {
  const { qaApi } = await import("./helpers/runScreenFixtures");
  return { apiClient: vi.fn(qaApi()) };
});

import { useComparisonPermissions } from "@/hooks/shared/useComparisonPermissions";
import { apiClient } from "@/integrations/api";
import { ApiError } from "@/integrations/api/client";

import {
  BLIND_PERMISSIONS,
  PARTICIPANTS_DOMAIN,
  ROB_FIELD,
  SIGNALING_QUESTION,
  makeDecision,
  makeQaRunView,
  qaApi,
} from "./helpers/runScreenFixtures";
vi.mock("@/services/articleScopeService", async () =>
  (await import("@/test/helpers/scopeMocks")).scopeServiceMock(['a1', 'a2']));

import { renderQaPage } from "./helpers/runScreenRender";

// A per-test apiClient override answers its own URLs and hands every other
// one to the shared default (template lists, files, suggestions).
const answerByDefault = qaApi();

const mockedPermissions = vi.mocked(useComparisonPermissions);

describe("QualityAssessmentFullScreen", () => {
  beforeEach(() => {
    // supabase + apiClient are mocked at module scope. Reset the permission
    // hook to the blind default; the compare-mode test overrides it.
    mockedPermissions.mockReturnValue(BLIND_PERMISSIONS);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the article in the title, and the tool with its version in the badge", async () => {
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("qa-kind-badge")).toHaveTextContent("Quality assessment PROBAST v1.0.0"),
    );
    expect(
      await within(screen.getByRole("navigation", { name: "breadcrumb" })).findByText("First article"),
    ).toBeInTheDocument();
  });

  it("AssessmentShell shows PDF panel toggle only in header (no in-shell toggle when pdfState provided)", async () => {
    // QA page passes pdfState to AssessmentShell so the RunHeader.PanelToggle
    // is the single PDF control — the in-shell toggle must be absent.
    renderQaPage();
    expect(screen.getByTestId("assessment-shell")).toBeInTheDocument();
    expect(
      screen.queryByTestId("assessment-shell-show-pdf"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("assessment-shell-pdf"),
    ).not.toBeInTheDocument();
  });

  it("renders one accordion per domain after template loads", async () => {
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("qa-domains")).toBeInTheDocument(),
    );
    expect(
      screen.getByTestId("qa-domain-participants"),
    ).toBeInTheDocument();
  });

  it("gives the assessment form the same section rail as extraction, one entry per domain", async () => {
    renderQaPage();
    const rail = await screen.findByRole("navigation", { name: "Section navigation" });
    expect(within(rail).getByRole("button", { name: /Participants/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse sections" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("first domain accordion opens by default exposing summary card", async () => {
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("qa-domains")).toBeInTheDocument(),
    );
    // Radix Accordion with defaultValue mounts the open item's content;
    // domain-judgment summary card is unique to the open domain.
    await waitFor(() =>
      expect(
        screen.getByTestId("qa-domain-summary-participants"),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText(/Domain judgment/i)).toBeInTheDocument();
  });

  it("says that nobody has started yet to somebody who can only read, and not as an error", async () => {
    vi.mocked(apiClient).mockImplementation(async (url: string) => {
      if (url === "/api/v1/hitl/sessions") throw new ApiError("RUN_NOT_STARTED", "Nobody has started.", 404);
      return answerByDefault(url);
    });
    renderQaPage();
    expect(await screen.findByTestId("not-started")).toHaveTextContent("Nobody has started this article yet");
    expect(screen.queryByTestId("qa-error")).not.toBeInTheDocument();
    vi.mocked(apiClient).mockImplementation(answerByDefault as typeof apiClient);
  });

  it("says so when the article is not in the project any more, and not as an error", async () => {
    vi.mocked(apiClient).mockImplementation(async (url: string) => {
      if (url === "/api/v1/hitl/sessions") throw new ApiError("ARTICLE_NOT_IN_PROJECT", "From the server", 404);
      return answerByDefault(url);
    });
    renderQaPage();
    expect(await screen.findByTestId("gone")).toHaveTextContent("This article is no longer in the project");
    expect(screen.queryByTestId("qa-error")).not.toBeInTheDocument();
    vi.mocked(apiClient).mockImplementation(answerByDefault as typeof apiClient);
  });

  it("renders form-panel container", async () => {
    renderQaPage();
    expect(screen.getByTestId("qa-form-panel")).toBeInTheDocument();
  });

  it("renders the shared RunHeader status chip once the run loads", async () => {
    renderQaPage();
    // The RunStatus chip (data-testid=run-stage-current) replaces the old
    // stage rail — its presence is the canonical marker that the RunHeader is
    // mounted.
    await waitFor(() =>
      expect(screen.getByTestId("run-stage-current")).toBeInTheDocument(),
    );
    // Old hand-rolled publish button is gone — PrimaryAction owns that slot now.
    expect(
      screen.queryByTestId("qa-publish-button"),
    ).not.toBeInTheDocument();
  });

  it("renders the AI actions menu with Extract with AI once the QA session is open", async () => {
    // RunHeader.AIActions is a menu: the Sparkles trigger opens named items.
    renderQaPage();
    const trigger = await screen.findByTestId("run-ai-actions");
    await userEvent.click(trigger);
    const item = await screen.findByRole("menuitem", {
      name: /extract with ai/i,
    });
    // The item stays enabled while the session is open and the run is not
    // finalized — it's the only entry point to the AI prefill flow.
    expect(item).not.toHaveAttribute("data-disabled");
  });

  it("Extract with AI click posts to /api/v1/extraction/sections with the session run id", async () => {
    const { apiClient } = (await import(
      "@/integrations/api"
    )) as unknown as { apiClient: ReturnType<typeof vi.fn> };
    apiClient.mockClear();

    renderQaPage();
    const trigger = await screen.findByTestId("run-ai-actions");
    await userEvent.click(trigger);
    const button = await screen.findByRole("menuitem", {
      name: /extract with ai/i,
    });
    await userEvent.click(button);

    await waitFor(() => {
      const sectionCalls = apiClient.mock.calls.filter(
        (call) => call[0] === "/api/v1/extraction/sections",
      );
      expect(sectionCalls.length).toBeGreaterThan(0);
      const lastBody = sectionCalls[sectionCalls.length - 1][1]?.body ?? {};
      expect(lastBody.runId).toBe("run-1");
      expect(lastBody.projectId).toBe("p1");
      expect(lastBody.articleId).toBe("a1");
      expect(lastBody.templateId).toBe("tpl-1");
      // QA must NOT auto-advance to REVIEW — the publish flow does that.
      expect(lastBody.autoAdvanceToReview).toBe(false);
      // Re-running AI should preserve user-entered values by default.
      expect(lastBody.skipFieldsWithHumanProposals).toBe(true);
    });
  });

  it("extract: reviewer primary action is Finish assessment — marks ready, never advances or finalizes", async () => {
    // Staged-flow regression: the old one-shot publish walked the run
    // extract → consensus → finalized in a single click, so consensus was
    // never a visitable stage. A reviewer's action is now the advisory
    // mark-ready — zero stage moves, zero consensus writes.
    vi.mocked(apiClient).mockClear();

    renderQaPage();
    const button = await screen.findByRole("button", { name: /finish assessment/i });
    await waitFor(() => expect(button).not.toHaveAttribute("disabled"));
    await userEvent.click(button);

    await waitFor(() => {
      const readyPosts = vi.mocked(apiClient).mock.calls.filter(([url]) =>
        typeof url === "string" && url.includes("/ready"),
      );
      expect(readyPosts).toHaveLength(1);
    });

    const sideEffects = vi.mocked(apiClient).mock.calls.filter(([url]) =>
      typeof url === "string"
        && (url.includes("/advance")
          || url.includes("/consensus")
          || url.includes("/approve-finalize")),
    );
    expect(sideEffects).toHaveLength(0);
  });

  it("extract: a manager starts consensus from the menu — advances to consensus ONLY, never finalizes", async () => {
    mockedPermissions.mockReturnValue({
      ...BLIND_PERMISSIONS,
      userRole: "manager" as const,
      isBlindMode: false,
      canSeeOthers: true,
      canResolveConflicts: true,
    });
    vi.mocked(apiClient).mockClear();

    renderQaPage();
    // Nobody finished: it waits in the menu, and asks first.
    await userEvent.click(await screen.findByRole("button", { name: /more options/i }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /start consensus/i }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: /start consensus/i }),
    );

    await waitFor(() => {
      const advances = vi.mocked(apiClient).mock.calls.filter(([url]) =>
        typeof url === "string" && url.includes("/advance"),
      );
      expect(advances).toHaveLength(1);
      expect(
        (advances[0][1] as { body: { target_stage: string } }).body.target_stage,
      ).toBe("consensus");
    });

    // The one-shot publish regression: no finalize advance, no approve-finalize,
    // and no blanket per-field manual_override consensus writes.
    const finalizeCalls = vi.mocked(apiClient).mock.calls.filter(([url, opts]) =>
      typeof url === "string"
        && (url.includes("/approve-finalize")
          || (url.includes("/advance")
            && (opts as { body?: { target_stage?: string } } | undefined)?.body
              ?.target_stage === "finalized")),
    );
    expect(finalizeCalls).toHaveLength(0);
    const consensusWrites = vi.mocked(apiClient).mock.calls.filter(([url]) =>
      typeof url === "string" && url.endsWith("/consensus"),
    );
    expect(consensusWrites).toHaveLength(0);
  });

  it("blind reviewer sees no compare control and stays on the assess view", async () => {
    // Default permissions (BLIND_PERMISSIONS) → canSeeOthers=false →
    // canCompare is false, so the CompareToggle never renders.
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("qa-domains")).toBeInTheDocument(),
    );
    // Compare view must not appear passively.
    expect(screen.queryByTestId("qa-compare-view")).not.toBeInTheDocument();
    // No visible compare affordance for a blind reviewer.
    expect(screen.queryByRole("button", { name: /^compare$/i })).not.toBeInTheDocument();
  });

  it("manager who may see peers gets a visible Compare toggle, clicking it renders the comparison", async () => {
    mockedPermissions.mockReturnValue({
      ...BLIND_PERMISSIONS,
      userRole: "manager",
      isBlindMode: false,
      canSeeOthers: true,
      canManageBlindMode: true,
    });

    renderQaPage();

    // Wait for domains to load so canCompare resolves (requires peer decisions).
    await waitFor(() =>
      expect(screen.getByTestId("qa-domains")).toBeInTheDocument(),
    );

    // The Compare toggle is now a visible top-level control (not a kebab item).
    const compareToggle = await screen.findByRole("button", { name: /^compare$/i });
    expect(compareToggle).toBeInTheDocument();

    // Still on the assess view before clicking.
    expect(screen.queryByTestId("qa-compare-view")).not.toBeInTheDocument();

    await userEvent.click(compareToggle);

    // Compare view replaces the domain accordions and renders the shared
    // server-blinded comparison table (peer column sourced from decisionsByCoord).
    await waitFor(() =>
      expect(screen.getByTestId("qa-compare-view")).toBeInTheDocument(),
    );
    expect(
      screen.getByTestId("run-reviewer-comparison"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("qa-domains")).not.toBeInTheDocument();
  });

  it("once published, compare keeps the published answer and the caller's own apart", async () => {
    mockedPermissions.mockReturnValue({ ...BLIND_PERMISSIONS, isBlindMode: false, canSeeOthers: true });
    const answer = { instance_id: "inst-1", field_id: "f-1" };
    vi.mocked(apiClient).mockImplementation(async (url: string) =>
      url === "/api/v1/runs/run-1/view"
        ? makeQaRunView({
            run: { stage: "finalized", status: "completed" },
            published_states: [
              { id: "ps-1", run_id: "run-1", ...answer, value: { value: "N" }, published_at: "2026-06-19T00:00:00Z", published_by: "u-1", version: 1 },
            ],
            decisions: [
              makeDecision({ id: "own", reviewer_id: "qa-test-reviewer-id", ...answer, value: { value: "PY" } }),
              makeDecision({ id: "peer", reviewer_id: "peer-reviewer-id", ...answer, value: { value: "N" } }),
            ],
          })
        : answerByDefault(url),
    );
    renderQaPage();
    await userEvent.click(await screen.findByRole("button", { name: /^compare$/i }));
    const table = await screen.findByTestId("run-reviewer-comparison");
    const headers = within(table).getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers.slice(1, 3)).toEqual(["Published", "You"]);
    const row = within(table).getAllByRole("row").find((line) => line.textContent?.includes("Appropriate data sources?"))!;
    expect(within(row).getAllByRole("cell").slice(0, 2).map((cell) => cell.textContent)).toEqual(["No", "Probably yes"]);
  });
});
describe("QualityAssessmentFullScreen — blind-reveal stage guards", () => {
  // Security-review finding (2026-07-02 #6): the Reveal affordance must mirror
  // the extraction screen's guards — offered only to a blind manager DURING
  // extract, and never once the run-scoped auto-reveal (peers_revealed) or a
  // consensus/finalized stage makes it redundant (ADR-0015).
  const BLIND_MANAGER = {
    ...BLIND_PERMISSIONS,
    userRole: "manager" as const,
    isBlindMode: true,
    canManageBlindMode: true,
  };

  function mockRunView({
    stage,
    peersRevealed = false,
  }: {
    stage: string;
    peersRevealed?: boolean;
  }) {
    vi.mocked(apiClient).mockImplementation(async (url: string) => {
      if (url === "/api/v1/hitl/sessions") {
        return {
          run_id: "run-1",
          kind: "quality_assessment",
          project_template_id: "tpl-1",
          instances_by_entity_type: { "et-1": "inst-1" },
        };
      }
      if (url === "/api/v1/runs/run-1/view") {
        return makeQaRunView({
          run: { stage, status: stage === "finalized" ? "completed" : "running" },
          peers_revealed: peersRevealed,
        });
      }
      if (url.includes("/suggestions")) {
        return { suggestions: [], count: 0 };
      }
      if (url.includes("/files") || url.includes("/text-blocks")) {
        return [];
      }
      return answerByDefault(url);
    });
  }

  beforeEach(() => {
    mockedPermissions.mockReturnValue(BLIND_MANAGER);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blind manager during extract sees Reveal inside the status popover", async () => {
    mockRunView({ stage: "extract" });
    renderQaPage();
    // Reveal lives in the RunStatus popover now (run-header declutter).
    await userEvent.click(await screen.findByTestId("run-stage-current"));
    expect(
      await screen.findByRole("button", { name: /reveal reviewers/i }),
    ).toBeInTheDocument();
  });

  it.each(["consensus", "finalized"])(
    "blind manager on a %s run sees no Reveal affordance",
    async (stage) => {
      mockRunView({ stage });
      renderQaPage();
      // The status chip mounts only once the run view has loaded, so
      // canReveal is settled by the time this resolves.
      await userEvent.click(await screen.findByTestId("run-stage-current"));
      await screen.findByTestId("run-status-popover");
      expect(
        screen.queryByRole("button", { name: /reveal reviewers/i }),
      ).not.toBeInTheDocument();
    },
  );

  it("run-scoped auto-reveal (peers_revealed) hides the Reveal affordance even during extract", async () => {
    mockRunView({ stage: "extract", peersRevealed: true });
    renderQaPage();
    await userEvent.click(await screen.findByTestId("run-stage-current"));
    await screen.findByTestId("run-status-popover");
    expect(
      screen.queryByRole("button", { name: /reveal reviewers/i }),
    ).not.toBeInTheDocument();
  });
});
describe("QualityAssessmentFullScreen — consensus dead affordances (D6)", () => {
  const SEEING_REVIEWER = {
    ...BLIND_PERMISSIONS,
    isBlindMode: false,
    canSeeOthers: true,
  };

  const DIVERGENT_DECISIONS = [
    {
      id: "dec-a",
      run_id: "run-1",
      instance_id: "inst-1",
      field_id: "f-1",
      reviewer_id: "peer-a",
      decision: "edit",
      proposal_record_id: null,
      value: { value: "Y" },
      rationale: null,
      created_at: new Date().toISOString(),
    },
    {
      id: "dec-b",
      run_id: "run-1",
      instance_id: "inst-1",
      field_id: "f-1",
      reviewer_id: "peer-b",
      decision: "edit",
      proposal_record_id: null,
      value: { value: "N" },
      rationale: null,
      created_at: new Date().toISOString(),
    },
  ];

  function mockConsensusView(
    consensusDecisions: unknown[] = [],
    decisions: unknown[] = DIVERGENT_DECISIONS,
  ) {
    vi.mocked(apiClient).mockImplementation(async (url: string) => {
      if (url === "/api/v1/hitl/sessions") {
        return {
          run_id: "run-1",
          kind: "quality_assessment",
          project_template_id: "tpl-1",
          instances_by_entity_type: { "et-1": "inst-1" },
        };
      }
      if (url === "/api/v1/runs/run-1/view") {
        return makeQaRunView({
          run: { stage: "consensus" },
          decisions,
          consensus_decisions: consensusDecisions,
          peers_revealed: true,
        });
      }
      if (url.includes("/suggestions")) {
        return { suggestions: [], count: 0 };
      }
      if (url.includes("/files") || url.includes("/text-blocks")) {
        return [];
      }
      return answerByDefault(url);
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("consensus: no Compare toggle even though canCompare's preconditions hold", async () => {
    mockedPermissions.mockReturnValue(SEEING_REVIEWER);
    mockConsensusView();
    renderQaPage();
    // The consensus resolve surface is up (its data preconditions hold)…
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    // …but the header offers no dead Compare toggle (D6).
    expect(screen.queryByRole("button", { name: /^compare$/i })).not.toBeInTheDocument();
  });

  it("consensus: an arbitrator sees resolve chrome (positive control)", async () => {
    // QA mirrors extraction (2026-07-09): resolving/publishing is arbitrator-only.
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView();
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    // Adopt buttons carry the real aria-label copy.
    expect(
      screen.getAllByRole("button", { name: /^use this answer: /i }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^write another answer$/i })).toBeInTheDocument();
  });

  it("consensus: a plain reviewer gets no resolve chrome (arbitrator-only writes)", async () => {
    // SEEING_REVIEWER has canResolveConflicts=false — a non-arbitrator reviewer
    // must not get resolve buttons whose /consensus click the backend 403s.
    mockedPermissions.mockReturnValue(SEEING_REVIEWER);
    mockConsensusView();
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: /^use this answer: /i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^write another answer$/i })).not.toBeInTheDocument();
  });

  it("consensus: an arbitrator can reopen the assessment from the More menu", async () => {
    // QA parks in consensus like extraction (ADR-0018), so the ADR-0017 undo is
    // offered here too — without it a consensus opened with nothing decided
    // could neither finalize nor go back.
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView();
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: /more options/i }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /reopen assessment/i }));
    await userEvent.click(await screen.findByRole("button", { name: /^reopen$/i }));
    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith(
        "/api/v1/runs/run-1/reopen-extraction",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("consensus: a plain reviewer is not offered Reopen assessment", async () => {
    mockedPermissions.mockReturnValue(SEEING_REVIEWER);
    mockConsensusView();
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: /more options/i }));
    // Precondition: the menu really opened, so the absence below is not vacuous.
    expect(await screen.findByRole("menuitem", { name: /help/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /reopen assessment/i }),
    ).not.toBeInTheDocument();
  });

  it("consensus: with nothing recorded, Publish explains instead of failing", async () => {
    // Nothing to publish and nothing resolved: the backend would reject
    // approve-finalize (EmptyFinalizeError), so the click must not reach it.
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView([], []);
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(toast.info).toHaveBeenCalledWith(
      expect.stringMatching(/there is nothing to publish/i),
    );
    expect(
      vi.mocked(apiClient).mock.calls.some(([url]) => String(url).includes("approve-finalize")),
    ).toBe(false);
  });

  it("consensus: a read-only viewer gets no resolve chrome (its writes 403)", async () => {
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "viewer" as never,
    });
    mockConsensusView();
    renderQaPage();
    await waitFor(() =>
      expect(screen.getByTestId("consensus-panel")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: /^use this answer: /i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^write another answer$/i })).not.toBeInTheDocument();
  });

  it("consensus: arbitrator with an unresolved divergence — Publish is gated, click never posts", async () => {
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView();
    renderQaPage();
    const button = await screen.findByRole("button", { name: "Publish" });
    await userEvent.click(button);
    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith("Questions with different answers still to settle: 1.");
    });
    const finalizePosts = vi.mocked(apiClient).mock.calls.filter(([url]) =>
      typeof url === "string" && url.includes("/approve-finalize"),
    );
    expect(finalizePosts).toHaveLength(0);
  });

  it("consensus: arbitrator with divergences resolved — Publish posts approve-finalize", async () => {
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView([
      {
        id: "cons-1",
        run_id: "run-1",
        instance_id: "inst-1",
        field_id: "f-1",
        consensus_user_id: "qa-test-reviewer-id",
        mode: "select_existing",
        selected_decision_id: "dec-a",
        value: { value: "Y" },
        rationale: null,
        created_at: new Date().toISOString(),
      },
    ]);
    renderQaPage();
    const button = await screen.findByRole("button", { name: "Publish" });
    await userEvent.click(button);
    await waitFor(() => {
      const finalizePosts = vi.mocked(apiClient).mock.calls.filter(([url]) =>
        typeof url === "string" && url.includes("/approve-finalize"),
      );
      expect(finalizePosts).toHaveLength(1);
    });
    // Finalization happens through approve-finalize alone — never a bare
    // advance(target=finalized) from the header.
    const bareFinalize = vi.mocked(apiClient).mock.calls.filter(([url, opts]) =>
      typeof url === "string"
        && url.includes("/advance")
        && (opts as { body?: { target_stage?: string } } | undefined)?.body
          ?.target_stage === "finalized",
    );
    expect(bareFinalize).toHaveLength(0);
  });

  it("consensus: Publish opens the next article in the worklist", async () => {
    // The article is done for good at this point, so the arbitrator should land
    // on the next one instead of staring at the run they just finalized.
    mockedPermissions.mockReturnValue({
      ...SEEING_REVIEWER,
      userRole: "manager" as const,
      canResolveConflicts: true,
    });
    mockConsensusView([
      {
        id: "cons-1",
        run_id: "run-1",
        instance_id: "inst-1",
        field_id: "f-1",
        consensus_user_id: "qa-test-reviewer-id",
        mode: "select_existing",
        selected_decision_id: "dec-a",
        value: { value: "Y" },
        rationale: null,
        created_at: new Date().toISOString(),
      },
    ]);
    renderQaPage();
    await userEvent.click(
      await screen.findByRole("button", { name: "Publish" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("probe-location")).toHaveTextContent(
        "/projects/p1/articles/a2/quality-assessment/tpl-1",
      ),
    );
  });
});

describe("QualityAssessmentFullScreen — jump to the next pending item", () => {
  const ANALYSIS = { ...PARTICIPANTS_DOMAIN, id: "et-2", name: "analysis", label: "Analysis", sort_order: 2 };
  const REQUIRED = { ...SIGNALING_QUESTION, id: "f-3", entity_type_id: "et-2", name: "q4_1", is_required: true };

  beforeEach(() => {
    mockedPermissions.mockReturnValue(BLIND_PERMISSIONS);
    tablesFixture.extraction_entity_types = [
      { ...PARTICIPANTS_DOMAIN, extraction_fields: [SIGNALING_QUESTION, ROB_FIELD] },
      { ...ANALYSIS, extraction_fields: [REQUIRED] },
    ];
    vi.mocked(apiClient).mockImplementation(async (url: string) =>
      url === "/api/v1/hitl/sessions"
        ? { run_id: "run-1", kind: "quality_assessment", project_template_id: "tpl-1",
            instances_by_entity_type: { "et-1": "inst-1", "et-2": "inst-2" } }
        : answerByDefault(url),
    );
  });

  afterEach(() => {
    delete tablesFixture.extraction_entity_types;
    vi.mocked(apiClient).mockImplementation(qaApi());
  });

  it("a jump to the next pending item marks the section it lands in active", async () => {
    renderQaPage();
    const rail = await screen.findByRole("navigation", { name: "Section navigation" });
    const analysis = await within(rail).findByRole("button", { name: /Analysis/ });
    const participants = within(rail).getByRole("button", { name: /Participants/ });
    // Precondition: the first domain owns the rail; "Analysis" is closed and pending.
    expect(participants).toHaveAttribute("aria-current", "true");
    expect(analysis).not.toHaveAttribute("aria-current");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(analysis).toHaveAttribute("aria-current", "true"));
    expect(participants).not.toHaveAttribute("aria-current");
  });
});
