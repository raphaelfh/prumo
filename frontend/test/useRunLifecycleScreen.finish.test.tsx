/**
 * Finishing and publishing on both run screens: a reopened article, a revision that would drop
 * published answers, a person who has the article to themselves, and what comes after.
 */
import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/api", () => ({ apiClient: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/copy", () => ({ t: (_n: string, k: string) => k }));
vi.mock("@/services/hitlConfigService", () => ({ setManagerReviewVisibility: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { toast } from "sonner";
import { ApiError } from "@/integrations/api/client";
import { runsKeys } from "@/hooks/runs/types";
import { api, coord, gap, order, posted, renderLifecycle, resetLifecycleApi, routeApi, type Options } from "./helpers/renderLifecycle";
import { ARBITRATOR, BLIND_PERMISSIONS, makeDecision, makeRunView } from "./helpers/runScreenFixtures";

beforeEach(resetLifecycleApi);

describe.each(["extraction", "qa"] as const)("Finish on a reopened article (%s)", (kind) => {
  const labels = (question: { confirmLabel: string; others?: { label: string }[] } | null) =>
    [question?.confirmLabel, ...(question?.others ?? []).map((other) => other.label)];
  const pressOther = (screen: ReturnType<typeof renderLifecycle>, label: string) =>
    act(() => screen.result.current.question!.others!.find((other) => other.label === label)!.onSelect());

  it("asks once about published answers left out and empty questions, and keeps them before finishing", async () => {
    const screen = renderLifecycle(kind, { unkept: [coord("f1"), coord("f2")], questions: [gap("f1", "optional"), gap("f2", "optional"), gap("f8", "optional"), gap("f9")] });
    await act(() => screen.result.current.transition!.onAdvance());
    expect(posted("ready")).toBeUndefined();
    expect(screen.result.current.question).toMatchObject({ lines: [{ text: "finishUnkept" }, { text: kind === "qa" ? "finishEmptyTooOne" : "finishEmptyToo" }, "finishUnkeptTeamEffect"] });
    expect(labels(screen.result.current.question)).toEqual(["finishKeep", "finishWithout", "showFirstEmpty"]);
    await act(() => screen.result.current.question!.onConfirm());
    expect(screen.keepPublished).toHaveBeenCalledExactlyOnceWith([coord("f1"), coord("f2")]);
    expect(order.indexOf("keep")).toBeLessThan(order.indexOf("/api/v1/runs/run-1/ready"));
    expect(screen.result.current.question).toBeNull();
  });

  it("finishes without them when the person says so", async () => {
    const screen = renderLifecycle(kind, { unkept: [coord("f1")] });
    await act(() => screen.result.current.transition!.onAdvance());
    await pressOther(screen, "finishWithout");
    expect(screen.keepPublished).not.toHaveBeenCalled();
    expect(posted("ready")).toBeDefined();
  });

  it("stays when they could not be kept", async () => {
    const screen = renderLifecycle(kind, { unkept: [coord("f1")] });
    screen.keepPublished.mockResolvedValue(false);
    await act(() => screen.result.current.transition!.onAdvance());
    await act(() => screen.result.current.question!.onConfirm());
    // Keeping says itself why it failed (useRunValues).
    expect(toast.error).not.toHaveBeenCalled();
    expect(posted("ready")).toBeUndefined();
  });

  it("goes to the first question it leaves out, a published one too, and sends nothing", async () => {
    const goToFirst = vi.fn();
    const left = [gap("f8"), gap("f1", "optional"), gap("f9")];
    const screen = renderLifecycle(kind, { unkept: [coord("f1")], questions: left, goToFirst });
    await act(() => screen.result.current.transition!.onAdvance());
    await pressOther(screen, "showFirstEmpty");
    expect(goToFirst).toHaveBeenCalledExactlyOnceWith(left);
    expect(posted("ready")).toBeUndefined();
  });
});

it.each([["none", "publishRequiredOne"], ["team", "finishRequiredOne"]] as const)(
  "extraction: a required question published before is filled by keeping it, never by leaving it out, and the question says so (others: %s)",
  async (others, why) => {
    const goToFirst = vi.fn();
    const { result } = renderLifecycle("extraction", {
      ownLeft: 1, unkept: [coord("f0"), coord("f1")], questions: [gap("f0", "optional"), gap("f1")], goToFirst,
      values: { i1_f5: "x" }, permissions: ARBITRATOR, view: makeRunView({ others }),
    });
    expect(result.current.transition?.gate.ok).toBe(true);
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question?.lines.at(-1)).toMatchObject({ text: why });
    expect(result.current.question?.others?.map((other) => other.label)).toEqual(["showFirstEmpty"]);
    await act(() => result.current.question!.others![0].onSelect());
    expect(goToFirst).toHaveBeenCalledExactlyOnceWith([gap("f1")]);
  },
);

describe.each(["extraction", "qa"] as const)("publishing a revision (%s)", (kind) => {
  const system = (field_id: string) => ({
    id: `p-${field_id}`, run_id: "run-1", instance_id: "i1", field_id, source: "system", proposed_value: { value: "old" },
  });
  const revision = () => makeRunView({
    run: { stage: "consensus" },
    entity_types: [{ id: "et", name: "et", label: "et", fields: [{ id: "f1" }, { id: "f2" }, { id: "f3" }] }] as never,
    proposals: [system("f1"), system("f2"), system("f3")] as never,
    decisions: [makeDecision({ id: "dec-a", reviewer_id: "peer-a", instance_id: "i1", field_id: "f1" })],
    peers_revealed: true,
  });
  const dropped = (count: number) =>
    new ApiError("PUBLISHED_VALUES_DROPPED", "Published answers that are not in this version", 409, undefined, { count });

  it("says how many published answers leave the article, shows the first, and names the number to the server", async () => {
    const { result } = renderLifecycle(kind, { view: revision(), permissions: ARBITRATOR });
    expect(result.current.consensus.dropped.coords).toEqual([coord("f2"), coord("f3")]);
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question).toMatchObject({ title: "finalizeTitle", confirmLabel: "publishWithout" });
    expect(result.current.question?.lines[0]).toBe("finalizeDropped");
    act(() => void result.current.question!.others![0].onSelect());
    expect(result.current.consensus.dropped.shown).toBe(1);
    expect(posted("approve-finalize")).toBeUndefined();
    await act(() => result.current.question!.onConfirm());
    expect(posted("approve-finalize")?.[1]).toMatchObject({ body: { drop_published: 2 } });
  });

  it("a cleared answer is no answer: it is named too, with who left it empty, and a final answer settles it", () => {
    const view = revision();
    const cleared = makeDecision({ id: "dec-b", reviewer_id: "peer-b", instance_id: "i1", field_id: "f2", value: { value: null } });
    const settled = { instance_id: "i1", field_id: "f3", value: { value: "final" } } as never;
    const { dropped } = renderLifecycle(kind, {
      view: { ...view, decisions: [...view.decisions, cleared], published_states: [settled] }, permissions: ARBITRATOR,
    }).result.current.consensus;
    expect(dropped.coords).toEqual([coord("f2")]);
    expect(dropped.leftEmptyBy.get("i1_f2")).toEqual(["peer-b"]);
  });

  it("when the server counts more, asks again with its number instead of publishing", async () => {
    routeApi({ "approve-finalize": dropped(5) });
    const { result } = renderLifecycle(kind, { view: revision(), permissions: ARBITRATOR });
    await act(() => result.current.transition!.onAdvance());
    await act(() => result.current.question!.onConfirm());
    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.question).toMatchObject({ lines: ["finalizeDropped"], confirmLabel: "publishWithout" });
    api.mockClear();
    routeApi();
    await act(() => result.current.question!.onConfirm());
    expect(posted("approve-finalize")?.[1]).toMatchObject({ body: { drop_published: 5 } });
  });
});

describe.each(["extraction", "qa"] as const)("a person who works alone (%s)", (kind) => {
  const alone = (options: Options = {}, run: Parameters<typeof makeRunView>[0] = {}) =>
    renderLifecycle(kind, { permissions: ARBITRATOR, values: { i1_f1: "x" }, view: makeRunView({ others: "none", ...run }), ...options });

  it("finishes and publishes in one step, and never reads about consensus or the others", async () => {
    const { result, worklist } = alone();
    expect(result.current.alone).toBe(true);
    expect(result.current.transition).toMatchObject({ label: "finishAndPublish", gate: { ok: true } });
    expect(result.current.startConsensus).toBeUndefined();
    expect(result.current.reviewers.header).not.toHaveProperty("ready");
    await act(() => result.current.transition!.onAdvance());
    expect(posted("finish-and-publish")?.[1]).toEqual({ method: "POST", body: { drop_published: 0 } });
    expect(posted("ready")).toBeUndefined();
    expect(posted("advance")).toBeUndefined();
    expect(worklist.goToArticle).toHaveBeenCalledWith("art-2");
  });

  it("keeps the same step after an earlier Finish", () => {
    const { result } = alone({}, { ready_count: 1, reviewers_ready: ["reviewer-1"] });
    expect(result.current.transition?.label).toBe("finishAndPublish");
  });

  it("is offered neither to reveal the others nor to compare with nobody", () => {
    const { result } = alone(
      { permissions: { ...BLIND_PERMISSIONS, userRole: "manager" } },
      { peers_revealed: false, decisions: [makeDecision({ id: "d1", reviewer_id: "reviewer-1" })] },
    );
    expect(result.current.reveal.canReveal).toBe(false);
    const sees = alone({}, { decisions: [makeDecision({ id: "d1", reviewer_id: "reviewer-1" })] });
    expect(sees.result.current.compare).toMatchObject({ available: false, jumpToDivergence: undefined });
  });

  it("asks before it publishes without published answers, and sends how many", async () => {
    const { result } = alone({ unkept: [coord("f1"), coord("f2")] });
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question).toMatchObject({
      title: "finishPublishTitle", lines: [{ text: "finishUnkept" }, "finishUnkeptEffect"], confirmLabel: "publishKeep",
    });
    await act(() => result.current.question!.others![0].onSelect());
    expect(posted("finish-and-publish")?.[1]).toMatchObject({ body: { drop_published: 2 } });
  });

  it("with no answer at all, publishing waits for one and sends nothing", async () => {
    const { result } = alone({ values: { i1_f1: "" }, questions: [gap("f1", "optional")] });
    expect(result.current.transition?.gate).toEqual({ ok: false, reason: "publishNothing" });
    await act(() => result.current.transition!.onAdvance());
    expect(toast.info).toHaveBeenCalledWith("publishNothing", undefined);
    expect(result.current.question).toBeNull();
    expect(posted("finish-and-publish")).toBeUndefined();
  });

  it("with no answer after a reopen, offers what was published and not to leave all of it out", async () => {
    const { result } = alone({ values: {}, unkept: [coord("f1")], questions: [gap("f1", "optional")] });
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question).toMatchObject({ lines: [{ text: "finishUnkeptOne" }, "publishNothing"], confirmLabel: "publishKeep" });
    expect(result.current.question?.others?.map((other) => other.label)).toEqual(["showFirstEmpty"]);
  });

  it("compares first where somebody who can no longer answer had worked, and is asked before", async () => {
    const { result } = alone({ values: {} }, { others: "left", ready_count: 0, reviewer_count: 1 });
    expect(result.current.alone).toBe(false);
    expect(result.current.transition?.label).toBe("runHeaderStartConsensus");
    expect(result.current.reviewers.header).not.toHaveProperty("ready");
    await act(() => result.current.transition!.onAdvance());
    expect(result.current.question).toMatchObject({ title: "othersLeftTitle", lines: ["othersLeftEffect", "startConsensusEffect"] });
    expect(posted("advance")).toBeUndefined();
    await act(() => result.current.question!.onConfirm());
    expect(posted("advance")?.[1]).toMatchObject({ body: { target_stage: "consensus" } });
  });

  it("when somebody joined meanwhile, says so and shows the article as it is now", async () => {
    routeApi({ "finish-and-publish": new ApiError("NOT_ALONE", "Somebody else works on it", 409) });
    const { result, invalidate } = alone();
    await act(() => result.current.transition!.onAdvance());
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Somebody else works on it");
    expect(result.current.question).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: runsKeys.detail("run-1") });
  });

  it.each([
    ["published answers it would drop", new ApiError("PUBLISHED_VALUES_DROPPED", "Dropped", 409, undefined, { count: 3 })],
    ["a missing answer", new ApiError("INCOMPLETE", "Required questions: 2", 400)],
  ])("a refusal for %s that comes after the person left opens nothing on the next article", async (_why, refusal) => {
    let refuse!: () => void;
    const screen = alone();
    api.mockImplementation((url: string) => (url.endsWith("finish-and-publish")
      ? new Promise((_, reject) => { refuse = () => reject(refusal); })
      : Promise.resolve({ reviewers: [] })));
    let publishing: unknown;
    act(() => { publishing = screen.result.current.transition!.onAdvance(); });
    await waitFor(() => expect(refuse).toBeDefined());
    screen.change({ runId: "run-of-another" });
    await act(async () => { refuse(); await publishing; });
    expect(screen.result.current.question).toBeNull();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("stepFailedElsewhere");
  });

  it("a question stays with the article it was asked about", async () => {
    const screen = alone({ unkept: [coord("f1")] });
    await act(() => screen.result.current.transition!.onAdvance());
    expect(screen.result.current.question).not.toBeNull();
    screen.change({ runId: "run-of-another" });
    expect(screen.result.current.question).toBeNull();
  });
});

describe("what comes after Finish", () => {
  it.each([["reviewer", null, "afterFinishManager nextArticle"], ["consensus", "team", "afterFinishYou nextArticle"]] as const)(
    "a %s on a team reads who does the next step",
    async (role, others, description) => {
      const { result } = renderLifecycle("extraction", {
        permissions: role === "reviewer" ? BLIND_PERMISSIONS : ARBITRATOR, view: makeRunView({ others }),
      });
      await act(() => result.current.transition!.onAdvance());
      expect(toast.success).toHaveBeenCalledWith("markReadySuccess", { description });
    },
  );

  it("whoever finished last, and may start consensus, stays on the article and reads that it can start", async () => {
    const { result, worklist } = renderLifecycle("extraction", { permissions: ARBITRATOR, view: makeRunView({ others: "team" }) });
    worklist.findNextToDo.mockResolvedValue({ id: "a1", title: "This one" });
    await act(() => result.current.transition!.onAdvance());
    expect(worklist.goToArticle).not.toHaveBeenCalled();
    expect(worklist.exit).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("markReadySuccess", { description: "everybodyFinished" });
  });
});
