/**
 * The run lifecycle both screens share, parametrised by kind (ADR-0018: QA
 * mirrors extraction). The transport (`apiClient`) is the only stub: each test
 * asserts the request a command issues, the order it flushes autosave in, the
 * cache it invalidates, and what the reviewer is told.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const expected = vi.hoisted(() => ({ count: 1, members: [] as unknown[] | undefined }));

vi.mock("@/integrations/api", () => ({ apiClient: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/copy", () => ({ t: (_n: string, k: string) => k }));
vi.mock("@/services/hitlConfigService", () => ({ setManagerReviewVisibility: vi.fn() }));
// The role-derived denominator reaches the supabase client (project members).
vi.mock("@/hooks/runs/useExpectedReviewerCount", () => ({
  useExpectedReviewerCount: () => expected.count,
}));
vi.mock("@/hooks/hitl/useProjectMembers", () => ({
  useProjectMembers: () => ({ data: expected.members }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { toast } from "sonner";
import { apiClient } from "@/integrations/api";
import { ApiError } from "@/integrations/api/client";
import { setManagerReviewVisibility } from "@/services/hitlConfigService";
import {
  useRunLifecycleScreen,
  useRunView,
  type UseRunLifecycleScreenArgs,
} from "@/hooks/runs/useRunLifecycleScreen";
import { runsKeys, type RunViewResponse } from "@/hooks/runs/types";
import type { RunScreenKind } from "@/lib/runs/runScreenKind";
import {
  ARBITRATOR,
  BLIND_PERMISSIONS,
  makeConsensusDecision,
  makeDecision,
  makeRunView,
} from "./helpers/runScreenFixtures";

const api = vi.mocked(apiClient);
const order: string[] = [];

function routeApi(failing: Record<string, Error> = {}) {
  api.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    order.push(url);
    const action = url.split("/").pop() ?? "";
    if (failing[action]) throw failing[action];
    if (action === "reviewers") return { reviewers: [] };
    if (action === "reopen") return { id: "run-2" };
    if (action === "view") return makeRunView();
    return init?.body ?? {};
  });
}

interface Options {
  view?: RunViewResponse;
  permissions?: typeof BLIND_PERMISSIONS;
  saveNow?: () => Promise<unknown>;
  finalizedRunId?: string | null;
  ownLeft?: number;
  unanswered?: number;
  values?: Record<string, unknown>;
  goToNextGap?: UseRunLifecycleScreenArgs["goToNextGap"];
  requiredCoords?: string[];
}

function renderLifecycle(kind: RunScreenKind, opts: Options = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const spies = {
    goToNextArticle: vi.fn((): { title: string | null } | null => ({ title: "Article 2" })),
    refetchSession: vi.fn(async () => undefined),
    refreshReaders: vi.fn(async () => undefined),
    saveNow: vi.fn(
      opts.saveNow ??
        (async () => {
          order.push("flush");
        }),
    ),
  };
  const view = "view" in opts ? opts.view : makeRunView();
  const kindTerms =
    kind === "extraction"
      ? { kind }
      : { kind, unanswered: opts.unanswered ?? 0 };
  const args = {
    ...kindTerms,
    ownLeft: opts.ownLeft ?? 0,
    projectId: "p1",
    runId: view ? view.run.id : null,
    runDetail: view,
    permissions: opts.permissions ?? BLIND_PERMISSIONS,
    currentUserId: "reviewer-1",
    values: opts.values ?? {},
    goToNextGap: opts.goToNextGap,
    requiredCoords: opts.requiredCoords ?? [],
    finalizedRunId: opts.finalizedRunId,
    ...spies,
  } as UseRunLifecycleScreenArgs;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result, rerender, unmount } = renderHook((props: UseRunLifecycleScreenArgs) => useRunLifecycleScreen(props), {
    wrapper,
    initialProps: args,
  });
  const change = (patch: Partial<UseRunLifecycleScreenArgs>) =>
    rerender({ ...args, ...patch } as UseRunLifecycleScreenArgs);
  return { result, invalidate, change, unmount, ...spies };
}

const posted = (action: string) =>
  api.mock.calls.find(([url]) => url === `/api/v1/runs/run-1/${action}`);

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  expected.count = 1;
  expected.members = [];
  routeApi();
});

describe("useRunView", () => {
  it("GETs /api/v1/runs/{runId}/view under the run's detail key", async () => {
    api.mockResolvedValueOnce(makeRunView());
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useRunView("run-1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api).toHaveBeenCalledWith("/api/v1/runs/run-1/view");
    expect(queryClient.getQueryData(runsKeys.detail("run-1"))).toEqual(result.current.data);
  });

  it("issues no request without a run", () => {
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useRunView(null), { wrapper });
    expect(result.current.isFetching).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });
});

describe.each(["extraction", "qa"] as const)("useRunLifecycleScreen (%s)", (kind) => {
  describe("Mark ready", () => {
    it("flushes autosave, POSTs ready, re-reads the run, opens the next article and says which", async () => {
      const { result, invalidate, goToNextArticle } = renderLifecycle(kind);
      await act(() => result.current.transition!.onAdvance());

      expect(order.indexOf("flush")).toBeLessThan(order.indexOf("/api/v1/runs/run-1/ready"));
      expect(posted("ready")?.[1]).toEqual({ method: "POST", body: { ready: true } });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
      expect(goToNextArticle).toHaveBeenCalledOnce();
      expect(toast.success).toHaveBeenCalledWith("markReadySuccess", { description: "nextArticle" });
    });

    describe("while the run is read again", () => {
      /** Finishes with the re-read held, lets `meanwhile` happen, then ends it. */
      const finishDuring = async (meanwhile: (screen: ReturnType<typeof renderLifecycle>) => void) => {
        const screen = renderLifecycle(kind);
        let end!: () => void;
        screen.refreshReaders.mockReturnValue(new Promise((resolve) => { end = () => resolve(undefined); }));
        let finishing: unknown;
        act(() => { finishing = screen.result.current.transition!.onAdvance(); });
        await waitFor(() => expect(screen.refreshReaders).toHaveBeenCalled());
        act(() => meanwhile(screen));
        await act(async () => { end(); await finishing; });
        return screen;
      };

      it("opens the next article of the list as it is now", async () => {
        const now = vi.fn(() => ({ title: "Article 3" }));
        const { goToNextArticle } = await finishDuring((screen) => screen.change({ goToNextArticle: now }));
        expect(goToNextArticle).not.toHaveBeenCalled();
        expect(now).toHaveBeenCalledOnce();
      });

      it.each([
        ["another article", (screen: ReturnType<typeof renderLifecycle>) => screen.change({ runId: "run-of-another" })],
        ["another page", (screen: ReturnType<typeof renderLifecycle>) => screen.unmount()],
      ])("a person who went to %s stays there, and is told it is done", async (_where, go) => {
        const { goToNextArticle } = await finishDuring(go);
        expect(goToNextArticle).not.toHaveBeenCalled();
        expect(toast.success).toHaveBeenCalledWith("markReadySuccess");
      });
    });

    it("after the last article, says the person is back at the list", async () => {
      const { result, goToNextArticle } = renderLifecycle(kind);
      goToNextArticle.mockReturnValue(null);
      await act(() => result.current.transition!.onAdvance());
      expect(toast.success).toHaveBeenCalledWith("markReadySuccess", { description: "backToList" });
    });

    it("sends nothing when the autosave flush fails", async () => {
      const { result, goToNextArticle } = renderLifecycle(kind, {
        saveNow: () => Promise.reject(new Error("offline")),
      });
      await act(() => result.current.transition!.onAdvance());
      expect(posted("ready")).toBeUndefined();
      expect(goToNextArticle).not.toHaveBeenCalled();
    });

    it("toasts a refusal and stays on the article", async () => {
      routeApi({ ready: new Error("Run is not in extract") });
      const { result, goToNextArticle } = renderLifecycle(kind);
      await act(() => result.current.transition!.onAdvance());
      expect(toast.error).toHaveBeenCalledWith("Run is not in extract");
      expect(goToNextArticle).not.toHaveBeenCalled();
    });
  });

  describe("Start consensus (arbitrator)", () => {
    const answered = { "i1_f1": { value: "Yes" } };

    it("asks when someone has not finished, with the count only, and sends nothing until the answer", async () => {
      expected.count = 2;
      const { result } = renderLifecycle(kind, {
        permissions: ARBITRATOR,
        view: makeRunView({ ready_count: 1, reviewers_ready: ["reviewer-1"] }),
        values: answered,
      });
      await act(() => result.current.transition!.onAdvance());
      expect(result.current.question?.title).toBe("startConsensusTitle");
      expect(order).not.toContain("flush");
      expect(posted("advance")).toBeUndefined();
      act(() => result.current.dismissQuestion());
      expect(result.current.question).toBeNull();
      expect(posted("advance")).toBeUndefined();

      await act(() => result.current.transition!.onAdvance());
      await act(() => result.current.question!.onConfirm());
      expect(result.current.question).toBeNull();
      expect(posted("advance")).toBeDefined();
    });

    it("waits in the menu while the arbitrator's own form is not finished", async () => {
      const { result } = renderLifecycle(kind, { permissions: ARBITRATOR, values: answered });
      expect(result.current.transition?.label).toBe(kind === "qa" ? "runHeaderFinishAssessment" : "runHeaderFinishExtraction");
      act(() => result.current.startConsensus!());
      expect(result.current.question?.title).toBe("startConsensusTitle");
      // Once it is the primary action, the menu does not repeat it.
      const ready = renderLifecycle(kind, {
        permissions: ARBITRATOR,
        view: makeRunView({ ready_count: 1, reviewers_ready: ["reviewer-1"] }),
      }).result;
      expect(ready.current.startConsensus).toBeUndefined();
    });

    it("is never offered to a reviewer, who reads why their answers are locked once it has begun", () => {
      expect(renderLifecycle(kind).result.current.startConsensus).toBeUndefined();
      expect(renderLifecycle(kind).result.current.lockedByConsensus).toBe(false);
      const view = makeRunView({ run: { stage: "consensus" } });
      expect(renderLifecycle(kind, { view }).result.current.lockedByConsensus).toBe(true);
      expect(renderLifecycle(kind, { view, permissions: ARBITRATOR }).result.current.lockedByConsensus).toBe(false);
    });
  });

  it("Start consensus flushes autosave, advances to consensus and re-reads the run", async () => {
    const { result, invalidate } = renderLifecycle(kind, {
      permissions: ARBITRATOR,
      view: makeRunView({ ready_count: 1, reviewers_ready: ["reviewer-1"] }),
    });
    expect(result.current.transition?.to).toBe("consensus");
    await act(() => result.current.transition!.onAdvance());
    expect(order.indexOf("flush")).toBeLessThan(order.indexOf("/api/v1/runs/run-1/advance"));
    expect(posted("advance")?.[1]).toEqual({ method: "POST", body: { target_stage: "consensus" } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
  });

  describe("in consensus (arbitrator)", () => {
    const consensusView = () =>
      makeRunView({
        run: { stage: "consensus" },
        decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })],
        peers_revealed: true,
      });

    it("Approve & finalize publishes, re-reads the run and the screen's readers, then opens the next article", async () => {
      const { result, invalidate, refreshReaders, goToNextArticle } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      expect(result.current.transition?.gate.ok).toBe(true);
      await act(() => result.current.transition!.onAdvance());
      expect(posted("approve-finalize")?.[1]).toEqual({ method: "POST" });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
      expect(refreshReaders).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith(
        kind === "qa" ? "finalizationSuccess" : "extractionScreenFinalizeSuccess",
        { description: "nextArticle" },
      );
      expect(goToNextArticle).toHaveBeenCalledOnce();
    });

    it("a refused Approve & finalize toasts the gate and stays", async () => {
      routeApi({ "approve-finalize": new Error("Unresolved divergence") });
      const { result, goToNextArticle } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      await act(() => result.current.transition!.onAdvance());
      expect(toast.error).toHaveBeenCalledWith("Unresolved divergence");
      expect(goToNextArticle).not.toHaveBeenCalled();
    });

    it("resolves a coord by adopting a decision or overriding it, then re-reads the run", async () => {
      const { result, invalidate } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      await act(() =>
        result.current.consensus.onSelectExisting({ instanceId: "i1", fieldId: "f1", decisionId: "dec-a" }),
      );
      expect(posted("consensus")?.[1]).toEqual({
        method: "POST",
        body: { instance_id: "i1", field_id: "f1", mode: "select_existing", selected_decision_id: "dec-a" },
      });
      await act(() =>
        result.current.consensus.onManualOverride({ instanceId: "i1", fieldId: "f1", value: "Maybe", rationale: "why" }),
      );
      expect(api.mock.calls.filter(([url]) => url.endsWith("/consensus")).at(-1)?.[1]).toEqual({
        method: "POST",
        body: {
          instance_id: "i1",
          field_id: "f1",
          mode: "manual_override",
          value: { value: "Maybe" },
          rationale: "why",
        },
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1"), exact: true });
    });

    it("a refused resolution rejects, so the override editor stays open", async () => {
      routeApi({ consensus: new Error("Forbidden") });
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      await expect(
        result.current.consensus.onSelectExisting({ instanceId: "i1", fieldId: "f1", decisionId: "dec-a" }),
      ).rejects.toThrow("Forbidden");
    });

    it("a value-contract refusal of an override toasts the server message and rejects", async () => {
      routeApi({ consensus: new ApiError("VALUE_CONTRACT_VIOLATION", "Refused by contract", 422) });
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      await expect(
        result.current.consensus.onManualOverride({ instanceId: "i1", fieldId: "f1", value: "Maybe", rationale: "why" }),
      ).rejects.toThrow("Refused by contract");
      expect(toast.error).toHaveBeenCalledWith("Refused by contract");
    });

    it("asks before publishing when a reviewer is missing, and a no sends nothing", async () => {
      expected.count = 3;
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      await act(() => result.current.transition!.onAdvance());
      expect(result.current.question?.title).toBe("finalizeTitle");
      act(() => result.current.dismissQuestion());
      expect(posted("approve-finalize")).toBeUndefined();
    });

    it("names what blocks publishing: nothing recorded", () => {
      const { result } = renderLifecycle(kind, {
        view: makeRunView({ run: { stage: "consensus" } }),
        permissions: ARBITRATOR,
      });
      expect(result.current.transition?.gate).toEqual({ ok: false, reason: "approveNothingRecorded" });
      void result.current.transition!.onAdvance();
      expect(toast.info).toHaveBeenCalledWith("approveNothingRecorded");
    });

    it("Reopen to extract asks, sends the same run back and re-reads", async () => {
      const { result, refreshReaders } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      expect(result.current.reopen.canReopenToExtract).toBe(true);
      act(() => result.current.reopen.reopenToExtract());
      expect(posted("reopen-extraction")).toBeUndefined();
      await act(() => result.current.question!.onConfirm());
      expect(result.current.question).toBeNull();
      expect(posted("reopen-extraction")?.[1]).toEqual({ method: "POST" });
      expect(refreshReaders).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith(
        kind === "qa" ? "reopenAssessmentToast" : "reopenExtractionToast",
      );
    });

    it("offers no compare toggle: the resolve table is the only compare surface", () => {
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      expect(result.current.compare.available).toBe(false);
      expect(result.current.compare.jumpToDivergence).toBeUndefined();
    });
  });

  it("Reopen for revision asks, then forks a child of the finalized run and re-resolves the session", async () => {
    const { result, invalidate, refetchSession } = renderLifecycle(kind, {
      view: makeRunView({ run: { stage: "finalized" } }),
    });
    expect(result.current.reopen.canReopen).toBe(true);
    expect(result.current.transition).toBeNull();
    act(() => result.current.reopen.reopenRevision());
    expect(result.current.question?.title).toBe("reopenRevisionTitle");
    expect(posted("reopen")).toBeUndefined();
    await act(() => result.current.question!.onConfirm());
    expect(posted("reopen")?.[1]).toEqual({ method: "POST" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-2") });
    expect(refetchSession).toHaveBeenCalledOnce();
    expect(result.current.reopen.reopening).toBe(false);
  });

  describe("reveal (ADR-0012)", () => {
    const blindManager: typeof BLIND_PERMISSIONS = { ...BLIND_PERMISSIONS, userRole: "manager" };

    it("is offered to a blind manager during extract only", () => {
      expect(renderLifecycle(kind, { permissions: blindManager }).result.current.reveal.canReveal).toBe(true);
      expect(renderLifecycle(kind).result.current.reveal.canReveal).toBe(false);
      expect(
        renderLifecycle(kind, {
          permissions: blindManager,
          view: makeRunView({ run: { stage: "consensus" } }),
        }).result.current.reveal.canReveal,
      ).toBe(false);
    });

    it("persists the kind's reveal, then refreshes permissions", async () => {
      vi.mocked(setManagerReviewVisibility).mockResolvedValue({} as never);
      const permissions = { ...blindManager, refresh: vi.fn(async () => undefined) };
      const { result } = renderLifecycle(kind, { permissions });
      result.current.reveal.onReveal();
      await waitFor(() => expect(permissions.refresh).toHaveBeenCalledOnce());
      expect(setManagerReviewVisibility).toHaveBeenCalledWith(
        "p1",
        kind === "qa" ? "quality_assessment" : "extraction",
        true,
      );
    });

    it("re-reads the blinded run view, not only the permissions", async () => {
      // The reveal flips the setting the run view's server-side blind filter
      // reads, so the cached view still hides peer decisions until it is
      // invalidated — permissions alone leave compare unavailable.
      vi.mocked(setManagerReviewVisibility).mockResolvedValue({} as never);
      const permissions = { ...blindManager, refresh: vi.fn(async () => undefined) };
      const { result, invalidate, refreshReaders } = renderLifecycle(kind, { permissions });
      result.current.reveal.onReveal();
      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({
          queryKey: runsKeys.detail("run-1"),
        }),
      );
      expect(refreshReaders).toHaveBeenCalled();
    });

    it("toasts a failed reveal", async () => {
      vi.mocked(setManagerReviewVisibility).mockRejectedValue(new Error("Network error"));
      const { result } = renderLifecycle(kind, { permissions: blindManager });
      result.current.reveal.onReveal();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Network error"));
    });
  });

  it("offers compare when the caller may see peers and peers exist; the jump opens it", () => {
    const view = makeRunView({ decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })] });
    expect(renderLifecycle(kind, { view }).result.current.compare.available).toBe(false);
    const { result } = renderLifecycle(kind, { view, permissions: ARBITRATOR });
    expect(result.current.compare.available).toBe(true);
    expect(result.current.compare.active).toBe(false);
    act(() => result.current.compare.jumpToDivergence!());
    expect(result.current.compare.active).toBe(true);
  });
});

describe("useRunLifecycleScreen — the kind-specific terms", () => {
  it("extraction: an incomplete form blocks Mark ready, and the click goes to the next gap and names it", () => {
    const goToNextGap = vi.fn(() => ({ label: "Sample size", place: "Model 2" }));
    const { result } = renderLifecycle("extraction", { ownLeft: 2, goToNextGap });
    expect(result.current.transition?.gate).toEqual({ ok: false, reason: "finishBlocked" });
    act(() => void result.current.transition!.onAdvance());
    expect(goToNextGap).toHaveBeenCalledOnce();
    expect(toast.info).toHaveBeenCalledWith("finishBlocked", { description: "nextGap" });
    expect(posted("ready")).toBeUndefined();
  });

  it("extraction: finalize waits on run-level required fields", () => {
    const view = makeRunView({
      run: { stage: "consensus" },
      decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })],
    });
    const { result } = renderLifecycle("extraction", {
      view,
      permissions: ARBITRATOR,
      requiredCoords: ["i1_f1", "i1_f2"],
    });
    expect(result.current.transition?.gate).toEqual({ ok: false, reason: "approveRequiredGaps" });
    expect(result.current.reviewers.header).toMatchObject({ unresolved: 0, toResolve: 1 });
  });

  it("qa: finishing with own questions left asks once, and never refuses", async () => {
    const { result } = renderLifecycle("qa", { ownLeft: 27 });
    expect(result.current.transition?.gate.ok).toBe(true);
    await act(() => result.current.transition!.onAdvance());
    expect(posted("ready")).toBeUndefined();
    expect(result.current.question).toMatchObject({ title: "finishTitle", lines: ["finishLeft", "finishEffect"] });
    await act(() => result.current.question!.onConfirm());
    expect(posted("ready")).toBeDefined();
  });

  it("qa: unanswered required questions are asked about, never refused (ADR-0018)", async () => {
    const view = makeRunView({
      run: { stage: "consensus" },
      decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })],
    });
    const { result } = renderLifecycle("qa", { view, permissions: ARBITRATOR, unanswered: 28 });
    expect(result.current.transition?.gate.ok).toBe(true);
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question).toMatchObject({ title: "finalizeTitle", lines: ["finalizeUnanswered"] });
    await act(() => result.current.question!.onConfirm());
    expect(posted("approve-finalize")).toBeDefined();
  });

  it("qa: a resolved coord counts as recorded", () => {
    const { result } = renderLifecycle("qa", {
      view: makeRunView({
        run: { stage: "consensus" },
        consensus_decisions: [makeConsensusDecision()],
      }),
      permissions: ARBITRATOR,
    });
    expect(result.current.transition?.gate.ok).toBe(true);
  });

  it("extraction alone opens compare on the run-scoped auto-reveal", () => {
    const view = makeRunView({
      decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })],
      peers_revealed: true,
    });
    expect(renderLifecycle("extraction", { view }).result.current.compare.available).toBe(true);
    expect(renderLifecycle("qa", { view }).result.current.compare.available).toBe(false);
  });

  it.each(["extraction", "qa"] as const)("%s shows the N/M ready hint during extract", (kind) => {
    const view = makeRunView({ ready_count: 1 });
    expect(renderLifecycle(kind, { view }).result.current.reviewers.header).toMatchObject({ ready: 1, readyTotal: 1 });
  });

  it("shows no ready count until the project's members are read", () => {
    expected.members = undefined;
    const { header } = renderLifecycle("extraction", { view: makeRunView({ ready_count: 1 }) }).result.current.reviewers;
    expect(header).not.toHaveProperty("ready");
    expect(header).not.toHaveProperty("readyTotal");
  });

  it("never reports more reviewers ready than expected", () => {
    const view = makeRunView({ ready_count: 2 });
    expect(renderLifecycle("extraction", { view }).result.current.reviewers.header).toMatchObject({
      ready: 2,
      readyTotal: 2,
    });
  });

  it("extraction: a separately-found finalized run is the reopen target when no run is open", async () => {
    const { result } = renderLifecycle("extraction", { view: undefined, finalizedRunId: "run-0" });
    expect(result.current.reopen).toMatchObject({ canReopen: true, published: true });
    act(() => result.current.reopen.reopenRevision());
    await act(() => result.current.question!.onConfirm());
    expect(api).toHaveBeenCalledWith("/api/v1/runs/run-0/reopen", { method: "POST" });
  });

  it("extraction: a viewer sees that separately-found run as published, with no reopen", () => {
    const { result } = renderLifecycle("extraction", {
      view: undefined,
      finalizedRunId: "run-0",
      permissions: { ...BLIND_PERMISSIONS, userRole: "viewer" },
    });
    expect(result.current.reopen).toMatchObject({ canReopen: false, published: true });
  });
});
