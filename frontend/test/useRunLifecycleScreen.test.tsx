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

vi.mock("@/integrations/api", () => ({ apiClient: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/copy", () => ({ t: (_n: string, k: string) => k }));
vi.mock("@/services/hitlConfigService", () => ({ setManagerReviewVisibility: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { toast } from "sonner";
import { ApiError } from "@/integrations/api/client";
import { setManagerReviewVisibility } from "@/services/hitlConfigService";
import { useRunView } from "@/hooks/runs/useRunLifecycleScreen";
import { runsKeys } from "@/hooks/runs/types";
import { api, coord, gap, makeMoves, order, posted, renderLifecycle, resetLifecycleApi, routeApi } from "./helpers/renderLifecycle";
import { ARBITRATOR, BLIND_PERMISSIONS, makeConsensusDecision, makeDecision, makeRunView } from "./helpers/runScreenFixtures";

beforeEach(resetLifecycleApi);

/** The answers sent to settle a question, in order. */
const picks = () => api.mock.calls.filter(([url]) => url.endsWith("/consensus")).map(([, init]) => init?.body);
const lastPick = () => picks().at(-1);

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
      const { result, invalidate, worklist } = renderLifecycle(kind);
      await act(() => result.current.transition!.onAdvance());

      expect(order.indexOf("flush")).toBeLessThan(order.indexOf("/api/v1/runs/run-1/ready"));
      expect(posted("ready")?.[1]).toEqual({ method: "POST", body: { ready: true } });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-2");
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
        const now = makeMoves("art-3");
        const { worklist } = await finishDuring((screen) => screen.change({ worklist: now }));
        expect(worklist.goToArticle).not.toHaveBeenCalled();
        expect(now.goToArticle).toHaveBeenCalledOnce();
      });

      it.each([
        ["another article", (screen: ReturnType<typeof renderLifecycle>) => screen.change({ runId: "run-of-another" })],
        ["another page", (screen: ReturnType<typeof renderLifecycle>) => screen.unmount()],
      ])("a person who went to %s stays there, and is told it is done", async (_where, go) => {
        const { worklist } = await finishDuring(go);
        expect(worklist.goToArticle).not.toHaveBeenCalled();
        expect(toast.success).toHaveBeenCalledWith("markReadySuccess");
      });
    });

    it("with nothing left to do, goes back to the list, says so, and offers the Overview", async () => {
      const { result, worklist } = renderLifecycle(kind);
      worklist.findNextToDo.mockResolvedValue(null);
      await act(() => result.current.transition!.onAdvance());
      expect(worklist.findNextToDo).toHaveBeenCalledWith("tpl-1", "reviewer-1");
      expect(worklist.exit).toHaveBeenCalledOnce();
      expect(toast.success).toHaveBeenCalledWith("markReadySuccess", expect.objectContaining({
        description: "nothingLeft", action: { label: "goToOverview", onClick: worklist.goToOverview } }));
    });

    it("when what is left cannot be read, goes back to the list and claims nothing", async () => {
      const { result, worklist } = renderLifecycle(kind);
      worklist.findNextToDo.mockResolvedValue(undefined);
      await act(() => result.current.transition!.onAdvance());
      expect(worklist.exit).toHaveBeenCalledOnce();
      expect(toast.success).toHaveBeenCalledWith("markReadySuccess", { description: "backToList" });
    });

    it("sends nothing when the autosave flush fails", async () => {
      const { result, worklist } = renderLifecycle(kind, {
        saveNow: () => Promise.reject(new Error("offline")),
      });
      await act(() => result.current.transition!.onAdvance());
      expect(posted("ready")).toBeUndefined();
      expect(worklist.goToArticle).not.toHaveBeenCalled();
    });

    it("toasts a refusal and stays on the article", async () => {
      routeApi({ ready: new Error("Run is not in extract") });
      const { result, worklist } = renderLifecycle(kind);
      await act(() => result.current.transition!.onAdvance());
      expect(toast.error).toHaveBeenCalledWith("Run is not in extract");
      expect(worklist.goToArticle).not.toHaveBeenCalled();
    });
  });

  describe("Start consensus (arbitrator)", () => {
    const answered = { "i1_f1": { value: "Yes" } };

    it("asks when someone has not finished, with the count only, and sends nothing until the answer", async () => {
      const { result } = renderLifecycle(kind, {
        permissions: ARBITRATOR,
        view: makeRunView({ ready_count: 1, reviewer_count: 2, reviewers_ready: ["reviewer-1"] }),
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

    it("Publish publishes, re-reads the run and the screen's readers, then opens the next article", async () => {
      const { result, invalidate, refreshReaders, worklist } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      expect(result.current.transition?.gate.ok).toBe(true);
      await act(() => result.current.transition!.onAdvance());
      expect(posted("approve-finalize")?.[1]).toEqual({ method: "POST", body: { drop_published: 0 } });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
      expect(refreshReaders).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith(
        kind === "qa" ? "finalizationSuccess" : "extractionScreenFinalizeSuccess",
        { description: "nextArticle" },
      );
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-2");
    });

    it("a refused Publish toasts the gate and stays", async () => {
      routeApi({ "approve-finalize": new Error("Unresolved divergence") });
      const { result, worklist } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      await act(() => result.current.transition!.onAdvance());
      expect(toast.error).toHaveBeenCalledWith("Unresolved divergence");
      expect(worklist.goToArticle).not.toHaveBeenCalled();
    });

    it("resolves a coord by adopting a decision or overriding it, then re-reads the run", async () => {
      const { result, invalidate } = renderLifecycle(kind, {
        view: consensusView(),
        permissions: ARBITRATOR,
      });
      await act(async () => result.current.consensus.onSelectExisting(coord("f1"), null, "dec-a"));
      expect(posted("consensus")?.[1]).toEqual({
        method: "POST",
        body: {
          instance_id: "i1", field_id: "f1", seen_consensus_id: null, mode: "select_existing", selected_decision_id: "dec-a",
        },
      });
      const stored = vi.fn();
      await act(async () =>
        result.current.consensus.onManualOverride(coord("f1"), "cons-1", { value: "Maybe", rationale: "why" }, stored),
      );
      expect(lastPick()).toEqual({
        instance_id: "i1",
        field_id: "f1",
        seen_consensus_id: "cons-1",
        mode: "manual_override",
        value: { value: "Maybe" },
        rationale: "why",
      });
      expect(stored).toHaveBeenCalledOnce();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1"), exact: true });
    });

    it("a refused answer says that it was not saved and why, keeps what was written, and reads the article again", async () => {
      routeApi({ consensus: new ApiError("VALUE_CONTRACT_VIOLATION", "Refused by contract", 422) });
      const { result, refreshReaders } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      const stored = vi.fn();
      await act(async () =>
        result.current.consensus.onManualOverride(coord("f1"), null, { value: "Maybe", rationale: "why" }, stored),
      );
      expect(toast.error).toHaveBeenCalledWith("answerNotSaved", { description: "Refused by contract" });
      expect(stored).not.toHaveBeenCalled();
      expect(refreshReaders).toHaveBeenCalled();
    });

    it("a person whose role changed hears that, and the page asks for their role again", async () => {
      routeApi({ consensus: new ApiError("HTTP_ERROR", "Forbidden", 403) });
      const refresh = vi.fn(async () => undefined);
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: { ...ARBITRATOR, refresh } });
      await act(async () => result.current.consensus.onSelectExisting(coord("f1"), null, "dec-a"));
      expect(toast.error).toHaveBeenCalledWith("answerNotSaved", { description: "stepRoleChanged" });
      expect(refresh).toHaveBeenCalledOnce();
    });

    describe("an answer whose reply is lost", () => {
      const choose = async (standing: Parameters<typeof makeConsensusDecision>[0] | null) => {
        const now = { ...consensusView(), consensus_decisions: standing ? [makeConsensusDecision(standing)] : [] };
        api.mockImplementation(async (url: string) => {
          if (url.endsWith("/consensus")) throw new Error("Failed to fetch");
          return url.endsWith("/reviewers") ? { reviewers: [] } : now;
        });
        const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
        const stored = vi.fn();
        await act(async () =>
          result.current.consensus.onManualOverride(coord("f1"), "cons-1", { value: "Maybe", rationale: "why" }, stored),
        );
        return stored;
      };

      it("is stored when the person's own new choice stands for the question", async () => {
        const stored = await choose({ id: "cons-2" });
        expect(stored).toHaveBeenCalledOnce();
        expect(toast.error).not.toHaveBeenCalled();
      });

      it.each([
        ["nothing stands", null],
        ["the one they saw stands", { id: "cons-1" }],
        ["somebody else's stands", { id: "cons-2", consensus_user_id: "other" }],
      ])("is not called unsaved, and the editor stays, when %s", async (_when, standing) => {
        const stored = await choose(standing);
        expect(stored).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledExactlyOnceWith("answerMaybeSaved", { description: "errors_connectionError" });
      });
    });

    describe("a question somebody else settled since the page read it", () => {
      const meanwhile = new ApiError("CONSENSUS_SETTLED_MEANWHILE", "Somebody settled it", 409);
      const pick = async () => {
        const settledView = { ...consensusView(), consensus_decisions: [makeConsensusDecision({ id: "cons-9", instance_id: "i1", field_id: "f1" })] };
        api.mockImplementation(async (url: string) => {
          if (url.endsWith("/consensus")) {
            if (!refusals.length) return {};
            throw refusals.pop();
          }
          return url.endsWith("/reviewers") ? { reviewers: [] } : settledView;
        });
        const view = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
        const stored = vi.fn();
        await act(async () =>
          view.result.current.consensus.onManualOverride(coord("f1"), null, { value: "Maybe", rationale: "why" }, stored),
        );
        return { ...view, stored };
      };
      let refusals: Error[] = [];
      beforeEach(() => {
        refusals = [meanwhile];
      });

      it("is shown, and asked about: theirs stays unless the person puts their own over it", async () => {
        const { result, stored } = await pick();
        expect(result.current.question).toMatchObject({ title: "settledMeanwhileTitle", cancelLabel: "settledMeanwhileKeep" });
        expect(toast.error).not.toHaveBeenCalled();
        act(() => result.current.dismissQuestion());
        expect(stored).not.toHaveBeenCalled();
        expect(picks()).toHaveLength(1);
      });

      it("takes the person's own answer on top of the one they now saw, and asks again over a third", async () => {
        const { result, stored } = await pick();
        refusals = [meanwhile];
        await act(async () => result.current.question!.onConfirm());
        expect(lastPick()).toMatchObject({ seen_consensus_id: "cons-9", value: { value: "Maybe" } });
        expect(result.current.question?.title).toBe("settledMeanwhileTitle");
        await act(async () => result.current.question!.onConfirm());
        expect(stored).toHaveBeenCalledOnce();
      });
    });

    it("publishing asks about an answer that is written and not used, and then lets it go", async () => {
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      act(() => result.current.consensus.drafts.start("i1_f1", "AUC", { id: "f1", label: "AUC" }, { value: "", rationale: "", seen: null }));
      act(() => result.current.consensus.drafts.change("i1_f1", { rationale: "Table 2" }));
      await act(async () => result.current.transition!.onAdvance());
      expect(result.current.question?.lines).toEqual(["finalizeUnusedOne"]);
      await act(async () => result.current.question!.onConfirm());
      expect(posted("approve-finalize")).toBeDefined();
      expect(result.current.consensus.drafts.typed).toEqual([]);
    });

    it("asks before publishing when a reviewer is missing, and a no sends nothing", async () => {
      const { result } = renderLifecycle(kind, { view: { ...consensusView(), answered_count: 1, reviewer_count: 3 }, permissions: ARBITRATOR });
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
        kind === "qa" ? "reopenSuccess" : "extractionScreenReopenSuccess",
      );
    });

    it("offers no compare toggle: the resolve table is the only compare surface", () => {
      const { result } = renderLifecycle(kind, { view: consensusView(), permissions: ARBITRATOR });
      expect(result.current.compare.available).toBe(false);
      expect(result.current.compare.jumpToDivergence).toBeUndefined();
    });
  });

  it("Reopen asks, then forks a child of the finalized run and re-resolves the session", async () => {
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
    const { result } = renderLifecycle("qa", { questions: [gap("f1"), gap("note", "optional")] });
    expect(result.current.transition?.gate.ok).toBe(true);
    await act(() => result.current.transition!.onAdvance());
    expect(posted("ready")).toBeUndefined();
    expect(result.current.question).toMatchObject({ title: "finishTitle", lines: [{ text: "finishEmptyOne" }, "finishEffect"] });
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

  it.each(["extraction", "qa"] as const)("%s offers compare once the article reveals its reviewers", (kind) => {
    const view = makeRunView({
      decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })],
      peers_revealed: true,
    });
    expect(renderLifecycle(kind, { view }).result.current.compare.available).toBe(true);
  });

  it.each(["extraction", "qa"] as const)("%s shows the N/M ready hint during extract", (kind) => {
    const view = makeRunView({ ready_count: 1 });
    expect(renderLifecycle(kind, { view }).result.current.reviewers.header).toMatchObject({ ready: 1, expected: 1 });
  });

  describe("when somebody who answered left, and one who is waited for did not answer", () => {
    const view = makeRunView({
      run: { stage: "consensus" },
      decisions: ["peer-a", "peer-who-left"].map((id) => makeDecision({ id: `dec-${id}`, reviewer_id: id })),
      answered_count: 1,
      reviewer_count: 2,
    });

    it("counts only those the run waits for", () => {
      expect(renderLifecycle("extraction", { view }).result.current.reviewers.header).toMatchObject({
        count: 2, expected: 2, answered: 1,
      });
    });

    it("says before publishing that one of them did not answer", async () => {
      const { result } = renderLifecycle("extraction", { view, permissions: ARBITRATOR });
      await act(() => result.current.transition!.onAdvance());
      expect(result.current.question).toMatchObject({ title: "finalizeTitle", lines: ["finalizeMissingReviewers"] });
      expect(posted("approve-finalize")).toBeUndefined();
    });

    it("counts nobody where nobody else can answer any more", async () => {
      const left = { ...view, others: "left" as const, answered_count: 0, reviewer_count: 1 };
      const { result } = renderLifecycle("extraction", { view: left, permissions: ARBITRATOR });
      expect(result.current.reviewers.header.answered).toBeNull();
      await act(() => result.current.transition!.onAdvance());
      expect(result.current.question).toBeNull();
      expect(posted("approve-finalize")).toBeDefined();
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

describe("two clicks on one step", () => {
  it.each([
    ["Finish", "ready", () => renderLifecycle("extraction")],
    ["Start consensus", "advance", () => renderLifecycle("extraction", {
      permissions: ARBITRATOR, view: makeRunView({ ready_count: 1, reviewers_ready: ["reviewer-1"] }),
    })],
    ["Approve", "approve-finalize", () => renderLifecycle("extraction", {
      permissions: ARBITRATOR,
      view: makeRunView({ run: { stage: "consensus" }, decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a" })] }),
    })],
  ])("%s is sent once, and the button waits until the article is read again", async (_name, action, render) => {
    const screen = render();
    let end!: () => void;
    screen.refreshReaders.mockReturnValue(new Promise((resolve) => { end = () => resolve(undefined); }));
    const { onAdvance } = screen.result.current.transition!;
    let first: unknown;
    act(() => { first = onAdvance(); void onAdvance(); });
    await waitFor(() => expect(screen.refreshReaders).toHaveBeenCalled());
    expect(screen.result.current.submitting).toBe(true);
    act(() => void screen.result.current.transition!.onAdvance());
    await act(async () => { end(); await first; });
    expect(api.mock.calls.filter(([url]) => url.endsWith(`/${action}`))).toHaveLength(1);
    expect(screen.result.current.submitting).toBe(false);
  });

  it("after a refusal reads the article again, so the screen shows where it stands", async () => {
    routeApi({ advance: new Error("This article is already published, so nothing was changed.") });
    const { result, invalidate } = renderLifecycle("extraction", {
      permissions: ARBITRATOR, view: makeRunView({ ready_count: 1, reviewers_ready: ["reviewer-1"] }),
    });
    await act(() => result.current.transition!.onAdvance());
    expect(toast.error).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
  });
});
