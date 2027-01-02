/**
 * The run screen chrome both kinds render: header compound, ⌘K palette,
 * pager, kebab, reveal and reopen affordances. Driven by the REAL lifecycle
 * hook over a RunView fixture; only the transport and the app-wide
 * notification plumbing are stubbed.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/api", () => ({ apiClient: vi.fn() }));
vi.mock("@/services/hitlConfigService", () => ({ setManagerReviewVisibility: vi.fn() }));
// Utility mounts NotificationCenter, whose import graph reaches the supabase
// client; it makes no supabase call here. Its AI-batch hooks are not under test.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null }, error: null }) } },
}));
vi.mock("@/hooks/useAiBatchJobSync", () => ({ useAiBatchJobSync: vi.fn() }));
vi.mock("@/hooks/extraction/useExtractionBatches", () => ({
  useCancelBatch: () => ({ mutate: vi.fn(), isPending: false }),
  useBatchDetail: () => ({ data: undefined }),
}));
vi.mock("@/components/extraction/batch/BatchDetailsSheet", () => ({ BatchDetailsSheet: () => null }));
// The reader pulls in pdfjs worker/canvas globals that crash jsdom — stub the
// component, keep the engine-free core store.
vi.mock("@prumo/pdf-viewer", async () => {
  const core = await vi.importActual<typeof import("@/pdf-viewer/core")>("@/pdf-viewer/core");
  return {
    PrumoPdfViewer: () => <div data-testid="pdf-viewer-stub">PDF</div>,
    articleFileSourceFromStorageKey: () => ({ kind: "lazy" as const, load: async () => ({ kind: "url" as const, url: "stub://" }) }),
    createViewerStore: core.createViewerStore,
    subscribeReaderLocate: core.subscribeReaderLocate,
  };
});

import { apiClient } from "@/integrations/api";
import { setManagerReviewVisibility } from "@/services/hitlConfigService";
import { useRunEditability } from "@/components/runs/RunEditabilityContext";
import { GuardedLink } from "@/components/layout/GuardedLink";
import { LeaveGuardDialog } from "@/components/layout/LeaveGuardDialog";
import { RunScreenShell } from "@/components/runs/RunScreenShell";
import { SidebarProvider } from "@/contexts/SidebarContext";
import { useRunLifecycleScreen, type RunWorklist } from "@/hooks/runs/useRunLifecycleScreen";
import { useRunReader } from "@/hooks/runs/useRunReader";
import { layout } from "@/lib/copy/layout";
import { useLeaveGuardStore } from "@/stores/leaveGuard";
import type { RunViewResponse } from "@/hooks/runs/types";
import type { RunScreenKind } from "@/lib/runs/runScreenKind";
import {
  ARBITRATOR,
  BLIND_PERMISSIONS,
  FAILED_PERMISSIONS,
  LOADING_PERMISSIONS,
  makeConsensusDecision,
  makeDecision,
  makeRunView,
} from "./helpers/runScreenFixtures";

// cmdk scrolls the active item into view, which jsdom does not implement.
Element.prototype.scrollIntoView = vi.fn();

const ARTICLES = [
  { id: "art-1", title: "Article 1" },
  { id: "art-2", title: "Article 2" },
  { id: "art-3", title: "Article 3" },
];

const noValues: ComponentProps<typeof RunScreenShell>["values"] = {
  values: {},
  refused: {},
  saving: false,
  conflicted: false,
  resumeDraftAfterConflict: vi.fn(async () => true),
  saveState: "idle",
  failing: false,
  lastSavedAt: null,
  saveNow: vi.fn(async () => undefined),
  publishedBefore: {},
  unkept: [],
  keepPublished: vi.fn(async () => true),
};

interface HarnessProps {
  values: typeof noValues;
  kind: RunScreenKind;
  view: RunViewResponse;
  permissions: typeof BLIND_PERMISSIONS;
  worklist: RunWorklist;
  progress: { completed: number; total: number };
  consensus?: ComponentProps<typeof RunScreenShell>["consensus"];
}

function Harness({ kind, view, permissions, worklist, progress, values, consensus = null }: HarnessProps) {
  const kindTerms = kind === "extraction" ? ({ kind, ownLeft: 0 } as const) : ({ kind, unanswered: 0 } as const);
  const lifecycle = useRunLifecycleScreen({
    ...kindTerms,
    questions: [],
    unkept: [],
    keepPublished: async () => true,
    goToNextGap: () => null,
    goToFirst: () => undefined,
    projectId: "p1",
    runId: view.run.id,
    runDetail: view,
    permissions,
    currentUserId: "reviewer-1",
    values: {},
    saveNow: async () => undefined,
    worklist,
    requiredCoords: [],
    refetchSession: async () => undefined,
  });
  const reader = useRunReader(false);
  return (
    <RunScreenShell
      lifecycle={lifecycle}
      runDetail={view}
      permissions={permissions}
      currentUserId="reviewer-1"
      worklist={worklist}
      reader={reader}
      projectId="p1"
      articleId={worklist.currentId}
      titleAdornment={<span data-testid="title-adornment" />}
      progress={progress}
      values={values}
      ai={{ pendingCount: 0, canExtract: false, extracting: false, onExtract: vi.fn(), onOpenSuggestions: vi.fn() }}
      formPanel={<FormProbe />}
      consensus={consensus}
    />
  );
}

function FormProbe() {
  return <div data-testid="form-panel" data-readonly={useRunEditability().readOnly} />;
}

function makeWorklist(currentId = "art-2", articles = ARTICLES): RunWorklist {
  return {
    articles,
    currentArticle: articles.find((a) => a.id === currentId) ?? null,
    isLoading: false,
    error: null,
    currentId,
    exitRoute: "/projects/p1",
    goToArticle: vi.fn(),
    findNextToDo: vi.fn(async () => undefined),
    goToOverview: vi.fn(),
    exit: vi.fn(),
  };
}

function renderShell(
  kind: RunScreenKind,
  {
    view = makeRunView(),
    permissions = BLIND_PERMISSIONS,
    worklist = makeWorklist(),
    progress = { completed: 0, total: 0 },
    values = noValues,
    consensus,
  }: Partial<HarnessProps> = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screenOf = (change: Partial<HarnessProps> = {}) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SidebarProvider>
          <Harness {...{ kind, view, permissions, worklist, progress, values, consensus, ...change }} />
          <GuardedLink to="/elsewhere">elsewhere</GuardedLink>
          <LeaveGuardDialog />
        </SidebarProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(screenOf());
  return { worklist, change: (change: Partial<HarnessProps>) => rerender(screenOf(change)) };
}

beforeEach(() => {
  vi.mocked(apiClient).mockImplementation(async (url: string) =>
    url.endsWith("/reviewers") ? { reviewers: [] } : [],
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe.each(["extraction", "qa"] as const)("RunScreenShell (%s)", (kind) => {
  it("is headed by the title of the open article, also when that is a removed copy the list leaves out", () => {
    const { change } = renderShell(kind);
    expect(screen.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent("Article 2");
    change({
      worklist: makeWorklist("gone"),
      view: makeRunView({ removed_duplicate: { title: "The removed copy", kept_article_id: "art-3", kept_title: null, takes_answers: true } }),
    });
    expect(screen.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent("The removed copy");
  });

  it("keeps help in the kebab and offers no feedback item", async () => {
    renderShell(kind);
    await userEvent.click(screen.getByRole("button", { name: /more/i }));
    expect(screen.getByRole("menuitem", { name: /help and shortcuts/i })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /send feedback/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Export Data/i)).not.toBeInTheDocument();
  });

  it("surfaces notifications (folded into the kebab: jsdom has no width) and renders the screen's title adornment", async () => {
    renderShell(kind);
    await userEvent.click(screen.getByRole("button", { name: /more/i }));
    expect(screen.getByRole("menuitem", { name: /notifications/i })).toBeInTheDocument();
    expect(screen.getByTestId("title-adornment")).toBeInTheDocument();
  });

  it("⌘K offers 'Show the status of this article', which opens the status popover", async () => {
    renderShell(kind);
    expect(screen.getByTestId("run-stage-current")).toBeInTheDocument();
    // jsdom's userAgent is not a Mac, so ⌘K is Ctrl+K here.
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.click(await screen.findByText("Show the status of this article"));
    expect(await screen.findByTestId("run-status-popover")).toBeInTheDocument();
  });

  it.each([
    [390, "error", false],
    [768, "error", false],
    [1200, "error", true],
    [390, "saving", true],
  ] as const)("at %ipx a save in state '%s' is told by the title: %s", (width, saveState, byTitle) => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
    renderShell(kind, { values: { ...noValues, saveState, failing: saveState === "error" } });
    const titleRow = screen.getByRole("navigation", { name: "breadcrumb" }).parentElement!;
    const told = screen.getByText(saveState === "error" ? "Not saved" : /^Saving/);
    expect(titleRow.contains(told)).toBe(byTitle);
    if (saveState === "error") {
      const again = screen.getAllByRole("button", { name: "Try again" });
      expect(again).toHaveLength(1);
      expect(titleRow.contains(again[0])).toBe(byTitle);
    }
    rect.mockRestore();
  });

  it.each(["error", "dirty", "saving"] as const)("on a phone a failed save keeps its place among the controls until one succeeds: %s", (saveState) => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 390 } as DOMRect);
    renderShell(kind, { values: { ...noValues, saveState, failing: true } });
    const controls = screen.getByTestId("run-stage-current").parentElement!.parentElement!;
    expect(within(controls).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(within(controls).getByText(saveState === "saving" ? /^Saving/ : "Not saved")).toBeInTheDocument();
    rect.mockRestore();
  });

  it("the primary button label carries no parenthetical", () => {
    renderShell(kind);
    const btn = screen.getByRole("button", { name: /^finish (extraction|assessment)/i });
    expect(btn.textContent).not.toMatch(/\(.*\)/);
  });

  describe("reveal (status popover)", () => {
    it("is absent unless the caller is a blind manager", async () => {
      renderShell(kind);
      await userEvent.click(screen.getByTestId("run-stage-current"));
      await screen.findByTestId("run-status-popover");
      expect(screen.queryByRole("button", { name: /reveal reviewers/i })).toBeNull();
    });

    it("lets a blind manager reveal reviewers", async () => {
      vi.mocked(setManagerReviewVisibility).mockResolvedValue({} as never);
      renderShell(kind, { permissions: { ...BLIND_PERMISSIONS, userRole: "manager" } });
      await userEvent.click(screen.getByTestId("run-stage-current"));
      await userEvent.click(await screen.findByRole("button", { name: /reveal reviewers/i }));
      expect(setManagerReviewVisibility).toHaveBeenCalledWith(
        "p1",
        kind === "qa" ? "quality_assessment" : "extraction",
        true,
      );
    });
  });

  describe("reopen to extract (kebab)", () => {
    const consensus = () => makeRunView({ run: { stage: "consensus" } });
    const item = kind === "qa" ? /reopen assessment/i : /reopen extraction/i;

    it("an arbitrator in consensus gets the item, which asks for confirmation", async () => {
      renderShell(kind, { view: consensus(), permissions: ARBITRATOR });
      await userEvent.click(screen.getByRole("button", { name: /more/i }));
      await userEvent.click(await screen.findByRole("menuitem", { name: item }));
      expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    });

    it("a reviewer does not", async () => {
      renderShell(kind, { view: consensus() });
      await userEvent.click(screen.getByRole("button", { name: /more/i }));
      expect(screen.queryByRole("menuitem", { name: item })).not.toBeInTheDocument();
    });
  });

  describe("steps other people feel", () => {
    it("the menu starts consensus while the arbitrator's own form is the primary action, and asks", async () => {
      renderShell(kind, { permissions: ARBITRATOR });
      expect(screen.getByRole("button", { name: /^finish (extraction|assessment)/i })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /more/i }));
      await userEvent.click(await screen.findByRole("menuitem", { name: /start consensus/i }));
      expect(await screen.findByRole("alertdialog")).toHaveTextContent("Finished: 0 of 1 reviewers.");
    });

    it("a reviewer whose form got locked reads why and by what step", () => {
      renderShell(kind, { view: makeRunView({ run: { stage: "consensus" } }) });
      expect(screen.getByTestId(`${kind}-locked-notice`)).toHaveTextContent(/^Consensus has started, so your answers are locked/);
    });

    it("an article removed as a duplicate says why nothing can be typed, and offers no step", async () => {
      const { worklist } = renderShell(kind, { permissions: ARBITRATOR, values: { ...noValues, saveState: "error" as const, failing: true },
        view: makeRunView({ others: "team", removed_duplicate: { title: "The removed copy", kept_article_id: "art-3", kept_title: "The one that stays", takes_answers: false } }) });
      expect(screen.getByTestId(`${kind}-removed-notice`)).toHaveTextContent(/^This article was removed as a duplicate, so it takes no answers/);
      expect(screen.getByTestId("form-panel")).toHaveAttribute("data-readonly", "true");
      expect(screen.queryByRole("button", { name: /^(finish|start consensus|try again)/i })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "The one that stays" }));
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-3");
    });

    it.each(["extract", "consensus", "finalized"] as const)("a removed article with answers says in %s that the review does not use them, and offers no step", (stage) => {
      renderShell(kind, { permissions: ARBITRATOR,
        view: makeRunView({ run: { stage }, others: "none", removed_duplicate: { title: "The removed copy", kept_article_id: "art-3", kept_title: null, takes_answers: true } }) });
      expect(screen.getByTestId(`${kind}-removed-notice`)).toHaveTextContent(/^This article was removed as a duplicate\. The answers here are kept, but the review does not use them\. Go on in Untitled article/);
      expect(screen.getByTestId("form-panel")).toHaveAttribute("data-readonly", String(stage !== "extract"));
      expect(screen.queryByRole("button", { name: /^(finish|start consensus|publish$|reopen)/i })).toBeNull();
    });

    it("a reviewer on a removed article in consensus is not sent to ask for a reopen nobody can do", () => {
      renderShell(kind, { view: makeRunView({ run: { stage: "consensus" }, removed_duplicate: { title: "The removed copy", kept_article_id: "art-3", kept_title: null, takes_answers: true } }) });
      expect(screen.getByTestId(`${kind}-removed-notice`)).toBeInTheDocument();
      expect(screen.queryByTestId(`${kind}-locked-notice`)).toBeNull();
    });

    it("the published banner's Reopen asks first and says the article leaves the export", async () => {
      renderShell(kind, { view: makeRunView({ run: { stage: "finalized" } }) });
      await userEvent.click(screen.getByTestId(`${kind}-reopen-button`));
      expect(await screen.findByRole("alertdialog")).toHaveTextContent("The article leaves the export until it is published again.");
    });
  });

  describe("a failed save", () => {
    it("offers to try again", async () => {
      const values = { ...noValues, saveState: "error" as const, failing: true };
      renderShell(kind, { values });
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(values.saveNow).toHaveBeenCalledOnce();
    });

    it("in a conflict, reads the newer answer first", async () => {
      const values = { ...noValues, saveState: "error" as const, failing: true, conflicted: true };
      renderShell(kind, { values });
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(values.resumeDraftAfterConflict).toHaveBeenCalledOnce();
      expect(values.saveNow).not.toHaveBeenCalled();
    });
  });

  describe("article pager", () => {
    it("prev and next page through the worklist", async () => {
      const { worklist } = renderShell(kind);
      await userEvent.click(screen.getByRole("button", { name: /previous article/i }));
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-1");
      await userEvent.click(screen.getByRole("button", { name: /next article/i }));
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-3");
    });

    it("the ends are aria-disabled, staying focusable", () => {
      renderShell(kind, { worklist: makeWorklist("art-1") });
      expect(screen.getByRole("button", { name: /previous article/i })).toHaveAttribute("aria-disabled", "true");
    });

    it("renders no pager for a single article", () => {
      renderShell(kind, { worklist: makeWorklist("art-1", [ARTICLES[0]]) });
      expect(screen.queryByRole("button", { name: /previous article/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /next article/i })).not.toBeInTheDocument();
    });
  });

  describe("choosing an article", () => {
    const counter = () => screen.getByRole("button", { name: "Go to article, 2 of 3" });
    const more = () => screen.getByRole("button", { name: "More options" });
    const input = () => screen.findByRole("combobox");
    const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const outside = () => makeWorklist("elsewhere");

    it("the counter opens the articles alone; ⌘K after it shows everything", async () => {
      renderShell(kind);
      await userEvent.click(counter());
      expect(await input()).toHaveAttribute("placeholder", "Search articles…");
      expect(screen.getByText("Article 3")).toBeInTheDocument();
      expect(screen.queryByText("Actions")).not.toBeInTheDocument();

      await userEvent.keyboard("{Escape}");
      await closed();
      await userEvent.keyboard("{Control>}k{/Control}");
      expect(await input()).toHaveAttribute("placeholder", "Type a command or search…");
      expect(screen.getByText("Actions")).toBeInTheDocument();
      expect(screen.getByText("Article 3")).toBeInTheDocument();
    });

    it("picking one navigates", async () => {
      const { worklist } = renderShell(kind);
      await userEvent.click(counter());
      await userEvent.click(await screen.findByText("Article 3"));
      expect(worklist.goToArticle).toHaveBeenCalledWith("art-3");
    });

    it("closing gives the focus back to the counter", async () => {
      renderShell(kind);
      await userEvent.click(counter());
      await input();
      await userEvent.keyboard("{Escape}");
      await closed();
      await waitFor(() => expect(counter()).toHaveFocus());
    });

    it("an open article outside the list has no pager, so the menu offers the list", async () => {
      renderShell(kind, { worklist: outside() });
      expect(screen.queryByRole("button", { name: /next article/i })).not.toBeInTheDocument();
      await userEvent.click(more());
      await userEvent.click(screen.getByRole("menuitem", { name: "Go to article…" }));
      expect(await input()).toHaveAttribute("placeholder", "Search articles…");
      expect(screen.queryByText("Actions")).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await closed();
      await waitFor(() => expect(more()).toHaveFocus());
    });

    it.each([
      ["the pager is there", () => makeWorklist()],
      ["the list is empty", () => makeWorklist("art-1", [])],
      ["the list has one article", () => makeWorklist("elsewhere", [ARTICLES[0]])],
    ])("the menu has no such item when %s", async (_when, worklist) => {
      renderShell(kind, { worklist: worklist() });
      await userEvent.click(more());
      expect(screen.queryByRole("menuitem", { name: "Go to article…" })).not.toBeInTheDocument();
    });
  });
});

describe("RunScreenShell — the status chip", () => {
  const progress = { completed: 21, total: 33 };
  const decisions = [
    makeDecision({ id: "dec-a", reviewer_id: "peer-a", value: { value: "Yes" } }),
    makeDecision({ id: "dec-b", reviewer_id: "peer-b", value: { value: "No" } }),
  ];
  const chip = () => screen.getByTestId("run-stage-current");

  it.each([
    ["the first permissions read is in flight", LOADING_PERMISSIONS],
    ["that read failed", FAILED_PERMISSIONS],
  ])("shows no figure and no dot while %s", (_when, permissions) => {
    renderShell("extraction", { view: makeRunView({ decisions, ready_count: 1 }), permissions, progress });
    expect(chip()).toHaveAccessibleName("Status: Extraction");
    expect(chip()).toHaveTextContent(/^Extraction$/);
    expect(screen.queryByTestId("run-status-divergent")).not.toBeInTheDocument();
  });

  it("shows the reviewer's figure once the role is known", () => {
    renderShell("extraction", { progress });
    expect(chip()).toHaveTextContent("21 of 33");
  });

  it("counts a diverging field until a consensus decision settles it", async () => {
    renderShell("extraction", {
      view: makeRunView({ run: { stage: "consensus" }, decisions }),
      permissions: ARBITRATOR,
    });
    expect(chip()).toHaveTextContent("1 to resolve");
    expect(screen.getByTestId("run-status-divergent")).toBeInTheDocument();
    await userEvent.click(chip());
    expect(await screen.findByTestId("run-status-popover")).toHaveTextContent("1 differ");
  });

  it("says nothing about divergence once it is resolved", async () => {
    renderShell("extraction", {
      view: makeRunView({
        run: { stage: "consensus" },
        decisions,
        consensus_decisions: [makeConsensusDecision()],
      }),
      permissions: ARBITRATOR,
    });
    expect(chip()).toHaveTextContent(/^Consensus$/);
    expect(screen.queryByTestId("run-status-divergent")).not.toBeInTheDocument();
    await userEvent.click(chip());
    expect(await screen.findByTestId("run-status-popover")).not.toHaveTextContent(/\d differ/);
  });
});

describe.each(["extraction", "qa"] as const)("RunScreenShell — nothing the server refuses (%s)", (kind) => {
  const VIEWER = { ...BLIND_PERMISSIONS, userRole: "viewer" as const };
  const CONSENSUS = { ...ARBITRATOR, userRole: "consensus" as const };
  const finish = () => screen.queryByRole("button", { name: /^finish (extraction|assessment)/i });
  const finalized = () => makeRunView({ run: { stage: "finalized" } });

  it.each([
    ["a viewer", VIEWER],
    ["a caller whose role is still loading", LOADING_PERMISSIONS],
  ])("%s gets no primary action in extract", (_who, permissions) => {
    renderShell(kind, { permissions });
    expect(finish()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start consensus/i })).not.toBeInTheDocument();
  });

  it("a failed permissions read leaves Finish: the server decides", () => {
    renderShell(kind, { permissions: FAILED_PERMISSIONS });
    expect(finish()).toBeInTheDocument();
  });

  it("a viewer reads that an unpublished article shows its answers later, and no empty form", async () => {
    renderShell(kind, { permissions: VIEWER, progress: { completed: 0, total: 4 } });
    expect(screen.getByTestId("not-published")).toHaveTextContent("The answers are shown here once the article is published.");
    expect(screen.queryByTestId("form-panel")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("run-stage-current"));
    expect(await screen.findByTestId("run-status-popover")).not.toHaveTextContent(/required/i);
  });

  it("a viewer who gave answers before their role changed still reads them", () => {
    renderShell(kind, { view: makeRunView({ current_values: [{ instance_id: "i", field_id: "f", decision: "edit", value: { value: "Yes" } }] as never }), permissions: VIEWER });
    expect(screen.queryByTestId("not-published")).not.toBeInTheDocument();
    expect(screen.getByTestId("form-panel")).toHaveAttribute("data-readonly", "true");
  });

  it("nobody reads that answers are hidden once they are published", async () => {
    renderShell(kind, { view: makeRunView({ run: { stage: "finalized" }, peers_revealed: true }) });
    await userEvent.click(screen.getByTestId("run-stage-current"));
    const popover = await screen.findByTestId("run-status-popover");
    expect(popover).not.toHaveTextContent(/blind|answers of other reviewers/i);
  });

  it("a viewer reads a published run and is offered no Reopen, in banner, menu or palette", async () => {
    renderShell(kind, { view: finalized(), permissions: VIEWER });
    expect(screen.getByTestId(`${kind}-finalized-badge`)).toBeInTheDocument();
    expect(screen.getByText("Published answers, read-only.")).toBeInTheDocument();
    expect(screen.queryByTestId(`${kind}-reopen-button`)).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("run-stage-current"));
    const popover = await screen.findByTestId("run-status-popover");
    expect(popover).toHaveTextContent("Published answers, read-only.");
    expect(popover).not.toHaveTextContent(/reopen/i);
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.getByRole("menuitem", { name: "Help and shortcuts" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /reopen/i })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.keyboard("{Control>}k{/Control}");
    await screen.findByText("Show the status of this article");
    expect(screen.queryByText(/reopen/i)).not.toBeInTheDocument();
  });

  it.each([
    ["reviewer", BLIND_PERMISSIONS],
    ["manager", ARBITRATOR],
    ["consensus", CONSENSUS],
  ])("a %s keeps Reopen in the banner and the menu", async (_role, permissions) => {
    renderShell(kind, { view: finalized(), permissions });
    expect(screen.getByTestId(`${kind}-reopen-button`)).toBeInTheDocument();
    expect(screen.getByText("Published answers, read-only. Reopen to change them.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.getByRole("menuitem", { name: /reopen/i })).toBeInTheDocument();
  });
});

describe("RunScreenShell — the kind-specific palette", () => {
  it.each([
    ["extraction", true],
    ["qa", false],
  ] as const)("%s: ⌘K offers the reopen items: %s", async (kind, offered) => {
    renderShell(kind, { view: makeRunView({ run: { stage: "finalized" } }) });
    await userEvent.keyboard("{Control>}k{/Control}");
    const palette = (await screen.findByText("Show the status of this article")).closest("[cmdk-root]") as HTMLElement;
    expect(within(palette).queryByText(/^reopen$/i) !== null).toBe(offered);
  });
});

describe("RunScreenShell — review question drift chip", () => {
  it("shows no chip when the run's review question matches the protocol", () => {
    renderShell("extraction", {
      view: makeRunView({
        review_question: "- Population: adults",
        review_question_revision: 2,
        project_protocol_revision: 2,
        review_question_drift: false,
      }),
    });
    expect(screen.queryByText("Review question changed")).not.toBeInTheDocument();
  });

  it("shows a chip whose tooltip names the pinned and current revisions", async () => {
    renderShell("extraction", {
      view: makeRunView({
        review_question: "- Population: adults",
        review_question_revision: 1,
        project_protocol_revision: 3,
        review_question_drift: true,
      }),
    });
    const chip = screen.getByText("Review question changed");
    await userEvent.hover(chip);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "This article keeps the review question of its first AI reading (version 1). Articles started now use version 3.",
    );
  });
});

describe("RunScreenShell — an answer written in consensus and not used yet", () => {
  const consensus: HarnessProps["consensus"] = {
    entityTypes: [{ id: "s1", label: "Outcome", fields: [{ id: "f1", label: "AUC", field_type: "text" }] }],
    instances: [{ id: "i1", entity_type_id: "s1" }],
    aiTrace: { articleId: "art-2", getHistory: async () => [], aiSuggestions: {} },
  };
  const view = () =>
    makeRunView({
      run: { stage: "consensus" },
      decisions: [
        makeDecision({ id: "dec-a", reviewer_id: "peer-a", value: { value: "0.71" } }),
        makeDecision({ id: "dec-b", reviewer_id: "peer-b", value: { value: "0.84" } }),
      ],
    });
  const write = async (rationale = "Read from table 2") => {
    const shell = renderShell("extraction", { view: view(), permissions: ARBITRATOR, consensus });
    await userEvent.click(screen.getByRole("button", { name: /write another answer/i }));
    const [value, why] = screen.getAllByRole("textbox");
    await userEvent.type(value, "0.79");
    await userEvent.type(why, rationale);
    return shell;
  };

  afterEach(() => useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true));

  it("is asked about before the page is left, and stays when the person does", async () => {
    await write();
    await userEvent.click(screen.getByRole("link", { name: "elsewhere" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: layout.leaveStay }));
    expect(screen.getAllByRole("textbox").map((box) => (box as HTMLInputElement).value)).toEqual(["0.79", "Read from table 2"]);
    // The browser asks about a reload and a closed tab.
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it("an editor nobody typed in holds nobody back", async () => {
    renderShell("extraction", { view: view(), permissions: ARBITRATOR, consensus });
    await userEvent.click(screen.getByRole("button", { name: /write another answer/i }));
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });

  it("can still be copied once the article is published, until the person discards it", async () => {
    const { change } = await write();
    expect(screen.queryByRole("region", { name: "Written here and not saved" })).not.toBeInTheDocument();
    change({ view: makeRunView({ run: { stage: "finalized" } }) });
    const left = screen.getByRole("region", { name: "Written here and not saved" });
    expect(left).toHaveTextContent("AUC");
    expect(left).toHaveTextContent("0.79");
    expect(left).toHaveTextContent("Rationale: Read from table 2");
    const user = userEvent.setup();
    await user.click(within(left).getByRole("button", { name: "Copy the text" }));
    expect(await navigator.clipboard.readText()).toBe("0.79\nRationale: Read from table 2");
    await userEvent.click(within(left).getByRole("button", { name: "Discard" }));
    expect(left).not.toBeInTheDocument();
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });

  it("also once the person may not settle differences any more", async () => {
    const { change } = await write();
    change({ permissions: BLIND_PERMISSIONS });
    expect(screen.getByRole("region", { name: "Written here and not saved" })).toHaveTextContent("0.79");
  });
});

describe("RunScreenShell — the locked table of somebody who may not settle differences", () => {
  it("shows the stored answer, and a refused one beside it as not saved", () => {
    renderShell("extraction", {
      view: makeRunView({
        run: { stage: "consensus" },
      }),
      consensus: {
        entityTypes: [{ id: "s1", label: "Outcome", fields: [
          { id: "f1", label: "AUC", field_type: "text" },
          { id: "f2", label: "Participants", field_type: "number" },
        ] }],
        instances: [{ id: "i1", entity_type_id: "s1" }],
        aiTrace: { articleId: "art-2", getHistory: async () => [], aiSuggestions: {} },
      },
      values: { ...noValues, values: { i1_f1: "0.71", i1_f2: 210 }, refused: { i1_f1: "0.82" } },
    });
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["0.71Not saved: 0.82", "210"]);
  });
});
