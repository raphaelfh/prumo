/**
 * The AI draft of a protocol in a real browser: from a question to the drafted document by keyboard,
 * leaving while it runs, a failed draft, a phone, and axe in both themes; and from an idea typed in
 * the "New Project" dialog to a running draft, or the empty document, whatever goes wrong on the way.
 * No model runs: the draft route alone is answered here, and what a draft would write goes in through
 * the real protocol save, so the page reads real data. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { createProject, landedOnProtocol, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { adminSelect } from "../_fixtures/supabase-admin";

type Draft = components["schemas"]["ProtocolDraftRead"];
type State = components["schemas"]["ProtocolDraftState"];
type Start = components["schemas"]["ProtocolDraftStart"];

const QUESTION = "In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?";
/** As long as a draft takes: a pasted protocol of about 20 pages. */
const LONG_TEXT = "Adults admitted with heart failure are followed for 30 days after discharge. ".repeat(800).slice(0, 60_000);
const LIMIT = /^You have used today's AI drafts\. You can start another one after /;
const inFiveHours = () => new Date(Date.now() + 5 * 3_600_000).toISOString();
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const DRAFTED = { review_title: "Drafted title", condition_studied: "Heart failure" };

test.afterEach(removeMade);

/**
 * The draft route of one page, answered from `state`, which a test changes as the run goes on. A
 * start is recorded and answered as the server does: its draft running, under its request id, or the
 * refusal that `refuse` holds for the next one.
 */
async function draftRoute(page: Page) {
  const server = {
    state: { engine_problem: null, engine: null, limit_until: null, draft: null, kept: null } as State,
    posts: [] as Start[],
    refuse: null as { status: number; code: string } | null,
    /** The latest start's draft, ended as given. */
    end(over: Partial<Draft>) {
      server.state = { ...server.state, draft: { ...server.state.draft!, ...over } };
    },
  };
  await page.route("**/api/v1/projects/*/protocol/draft", async (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": (await request.headerValue("origin")) ?? "*",
      "access-control-allow-credentials": "true",
    };
    const posted = request.method() === "POST";
    if (posted) {
      const start = request.postDataJSON() as Start;
      server.posts.push(start);
      const refusal = server.refuse;
      server.refuse = null;
      if (refusal) {
        const error = { code: refusal.code, message: "Refused" };
        await route.fulfill({ status: refusal.status, headers, json: { ok: false, error, trace_id: "e2e" } });
        return;
      }
      server.state = {
        ...server.state,
        draft: {
          id: crypto.randomUUID(),
          request_id: start.request_id,
          status: "running",
          source: (start.text ?? "").length < 1000 ? "idea" : "protocol",
          mine: true,
          author_name: "E2E Owner",
          created_at: new Date().toISOString(),
          error_code: null,
          version: null,
          filled: [],
          skipped: [],
          input_text: null,
        },
      };
    }
    await route.fulfill({ status: posted ? 202 : 200, headers, json: { ok: true, data: server.state, trace_id: "e2e" } });
  });
  return server;
}

/** What the run does when it succeeds, written through the real save; then the draft is done. */
async function finishDraft(page: Page, server: Awaited<ReturnType<typeof draftRoute>>, token: string, projectId: string): Promise<void> {
  const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol`;
  const headers = authHeaders(token, createTraceId("e2e-draft"));
  const read = await page.request.get(url, { headers });
  expect(read.ok(), await read.text()).toBe(true);
  const base = (await read.json()).data.base_version;
  const saved = await page.request.patch(url, { headers, data: { base_version: base, fields: DRAFTED } });
  expect(saved.ok(), await saved.text()).toBe(true);
  server.end({ status: "done", version: (await saved.json()).data.version, filled: Object.keys(DRAFTED) });
}

async function openProtocol(page: Page): Promise<void> {
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByTestId("app-shell").getByRole("button", { name: /^Research question/ })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/tab=protocol/);
}

/** Press Tab until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeEnabled();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, "Tab never reached it").toBeFocused();
}

const box = (page: Page): Locator => page.getByLabel("Your question or idea");
const draftButton = (page: Page): Locator => page.getByRole("button", { name: "Draft my protocol" });
const waitLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafting your protocol." });
const tooLong = (page: Page): Locator => page.getByRole("status").filter({ hasText: "The AI took too long." });
const doneLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafted with AI: 2 fields." });

/** The page's own surface; the rail around it is the shell's. */
const PAGE = ["main", "header"];
const DIALOG = ["[role='dialog']"];
const LIST = ["[role='listbox']"];

/** What axe finds under these roots, as readable lines. */
async function violations(page: Page, roots: string[]): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  for (const root of roots) builder = builder.include(root);
  // A review type is named by its label alone, and the line under it is its description. This rule
  // wants every visible word of an option in its name, so it is left out for the list only.
  if (roots === LIST) builder = builder.disableRules(["label-content-name-mismatch"]);
  const result = await builder.withTags(AXE_TAGS).analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

/** Nothing is moving or fading; the wait's spinner turns for as long as the wait and is left aside. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity),
  );
}

async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}

/**
 * Nothing scrolls sideways, and every visible button's, link's and option's hit box under these
 * roots, the transparent `::after` box of ui/touch.ts included, is 44px both ways. A dialog and a
 * list are portalled, fixed and clipped, so they never widen the document: they, and what scrolls
 * inside them, must not be wider than their own box either, and nothing in them may reach past their
 * sides. The last is for the footer: a reversed flex column does not report its overflow in
 * `scrollWidth`.
 */
async function expectFitsPhone(page: Page, where: string, roots: string[] = PAGE): Promise<void> {
  await settled(page);
  const found = await page.evaluate((scopes) => {
    const small: string[] = [];
    const overflowing: string[] = [];
    const targets = `:is(${scopes.join(",")}) :is(button, a[href], [role='button'], [role='option'])`;
    for (const element of document.querySelectorAll(targets)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(element).visibility === "hidden") continue;
      const after = getComputedStyle(element, "::after");
      const grown = after.position === "absolute";
      const width = Math.max(box.width, grown ? parseFloat(after.width) || 0 : 0);
      const height = Math.max(box.height, grown ? parseFloat(after.height) || 0 : 0);
      if (width < 43.5 || height < 43.5) {
        const name = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 40);
        small.push(`${name || element.tagName} ${Math.round(width)}x${Math.round(height)}`);
      }
    }
    const measured = document.querySelectorAll(scopes.join(","));
    for (const root of measured) {
      if (!root.matches("[role='dialog'], [role='listbox']")) continue;
      const edges = root.getBoundingClientRect();
      for (const element of [root, ...root.querySelectorAll("*")]) {
        const name = `${element.tagName} ${element.getAttribute("role") ?? element.getAttribute("class") ?? ""}`.slice(0, 80);
        const scrolls = element === root || ["auto", "scroll"].includes(getComputedStyle(element).overflowY);
        if (scrolls && element.scrollWidth > element.clientWidth) {
          overflowing.push(`${name}: ${element.scrollWidth} > ${element.clientWidth}`);
        }
        const box = element.getBoundingClientRect();
        if (box.width > 0 && (box.left < edges.left - 0.5 || box.right > edges.right + 0.5)) {
          overflowing.push(`${name}: from ${Math.round(box.left)} to ${Math.round(box.right)}, past its root`);
        }
      }
    }
    return { small, overflowing, roots: measured.length, wider: document.documentElement.scrollWidth - window.innerWidth };
  }, roots);
  expect(found.roots, `${where}: nothing to measure`).toBeGreaterThan(0);
  expect(found.wider, `${where}: pixels wider than the screen`).toBeLessThanOrEqual(0);
  expect(found.overflowing, `${where}: wider than its own box`).toEqual([]);
  expect(found.small, `${where}: targets under 44px`).toEqual([]);
}

/** A name for a project that an idea will make: its first line, known before the submit so it can be removed. */
function ideaName(label: string): string {
  const name = uniqueName(label);
  made.names.add(name);
  return name;
}

async function openNewProject(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New Project" }).first().click();
  await expect(box(page)).toBeFocused();
}

/**
 * The New project dialog's states, opened from the hub, each given to `look`. It ends closed, with
 * no text held for the next project.
 */
async function dialogStates(page: Page, look: (state: string) => Promise<void>): Promise<void> {
  await openNewProject(page);
  await box(page).fill(QUESTION);
  await look("dialog, idea");
  await box(page).fill(LONG_TEXT);
  await look("dialog, long text");
  await box(page).fill(`${LONG_TEXT}${"x".repeat(100)}`);
  await expect(draftButton(page)).toBeDisabled();
  await look("dialog, over the limit");
  await page.getByRole("button", { name: "I already have records" }).click();
  await page.getByLabel("Project name").fill("ab");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("Write at least 3 characters.")).toBeVisible();
  await look("dialog, name error");
  await page.getByLabel("Project name").fill("");
  await page.getByRole("button", { name: "Back" }).click();
  await box(page).fill("");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function openReviewTypes(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: "Review type" }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
}

test.describe("Protocol draft", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });

  test("an idea becomes a running draft in one submit, by keyboard alone", async ({ page }) => {
    const server = await draftRoute(page);
    await loginViaUi(page);
    const name = ideaName("draft idea");
    await tabTo(page, page.getByRole("button", { name: "New Project" }).first());
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await page.keyboard.type(QUESTION);
    await tabTo(page, draftButton(page));
    await page.keyboard.press("Enter");

    await landedOnProtocol(page);
    await expect(waitLine(page)).toBeFocused();
    expect(server.posts.map((post) => post.text)).toEqual([`${name}\n${QUESTION}`]);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText(name);
    await page.reload();
    await expect(waitLine(page)).toBeVisible();
    expect(server.posts).toHaveLength(1);
  });

  test("the same dialog in the sidebar does the same, and by hand it fills the review question", async ({ page }) => {
    const server = await draftRoute(page);
    await loginViaUi(page);
    await createProject(page, uniqueName("draft switcher"));
    const shell = page.getByTestId("app-shell");
    const openFromSwitcher = async () => {
      await shell.locator('[aria-keyshortcuts="G S"]').click();
      await page.getByRole("menuitem", { name: "Create new project" }).click();
      await expect(box(page)).toBeFocused();
    };

    const drafted = `${ideaName("draft sidebar")}\n${QUESTION}`;
    await openFromSwitcher();
    await box(page).fill(drafted);
    await draftButton(page).click();
    await landedOnProtocol(page);
    await expect(waitLine(page)).toBeFocused();
    expect(server.posts.map((post) => post.text)).toEqual([drafted]);

    // The next project has no draft of its own; the address changes first, so the new one is awaited.
    server.state = { ...server.state, draft: null };
    await shell.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/tab=overview/);
    const byHand = `${ideaName("draft by hand")}\n${QUESTION}`;
    await openFromSwitcher();
    await box(page).fill(byHand);
    await page.getByRole("button", { name: "Fill it in myself" }).click();
    await landedOnProtocol(page);
    const question = page.getByLabel("Review question", { exact: true });
    await expect(question).toHaveValue(byHand);
    await expect(question).toBeFocused();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    expect(server.posts).toHaveLength(1);
  });

  test("a start that is refused keeps the text and says why", async ({ page }) => {
    const server = await draftRoute(page);
    // The start on arrival is always sent: the refusal and the state that names it agree.
    server.state = { ...server.state, engine_problem: "PROTOCOL_DRAFT_LIMIT", limit_until: inFiveHours() };
    server.refuse = { status: 429, code: "PROTOCOL_DRAFT_LIMIT" };
    await loginViaUi(page);
    const idea = `${ideaName("draft refused")}\n${QUESTION}`;
    await openNewProject(page);
    await box(page).fill(idea);
    // The reason and the text are on screen before the start is answered: wait for the refusal, and
    // for the state the page reads after it.
    const refused = page.waitForResponse((response) => response.url().endsWith("/protocol/draft") && response.request().method() === "POST");
    const reread = page.waitForResponse(
      (response) => response.url().endsWith("/protocol/draft") && response.request().method() === "GET" && server.posts.length > 0,
    );
    await draftButton(page).click();
    expect((await refused).status()).toBe(429);
    await reread;

    await landedOnProtocol(page);
    await expect(page.getByRole("status").filter({ hasText: LIMIT })).toBeFocused();
    await expect(box(page)).toHaveValue(idea);
    expect(server.posts).toHaveLength(1);
  });

  test("going elsewhere while the project is being created starts nothing", async ({ page }) => {
    const server = await draftRoute(page);
    await loginViaUi(page);
    await createProject(page, uniqueName("draft stay"));
    const name = ideaName("draft left");
    const idea = `${name}\n${QUESTION}`;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/rest/v1/rpc/create_project_with_member", async (route) => {
      await held;
      await route.continue();
    });
    const shell = page.getByTestId("app-shell");
    await shell.locator('[aria-keyshortcuts="G S"]').click();
    await page.getByRole("menuitem", { name: "Create new project" }).click();
    await box(page).fill(idea);
    await draftButton(page).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await shell.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/tab=overview/);
    const chosen = page.url();

    release();
    await expect(page.getByText("Project created successfully!")).toBeVisible();
    // The reloaded list names the project: by then the answer has landed, and nothing moved.
    await shell.locator('[aria-keyshortcuts="G S"]').click();
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
    expect(page.url()).toBe(chosen);

    // The text waits in the new project.
    await page.getByRole("menuitem", { name }).click();
    await openProtocol(page);
    await expect(box(page)).toHaveValue(idea);
    expect(server.posts).toHaveLength(0);
  });

  test("a long pasted text without an engine loses nothing", async ({ page }) => {
    const server = await draftRoute(page);
    server.state = { ...server.state, engine_problem: "MISSING_API_KEY" };
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await loginViaUi(page);
    const pasted = `${ideaName("draft paste")}\n${LONG_TEXT}`.slice(0, 60_000);
    await openNewProject(page);
    await box(page).fill(pasted);
    await page.getByRole("button", { name: "Fill it in myself" }).click();

    await landedOnProtocol(page);
    await expect(page.getByText("Your text is kept.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Copy it" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(pasted);
    expect(server.posts).toHaveLength(0);
  });

  test("a creation that fails keeps the text, and the next try works", async ({ page }) => {
    const server = await draftRoute(page);
    await loginViaUi(page);
    const name = ideaName("draft retry");
    const idea = `${name}\n${QUESTION}`;
    const create = "**/rest/v1/rpc/create_project_with_member";
    await page.route(create, async (route) => {
      const headers = { "access-control-allow-origin": (await route.request().headerValue("origin")) ?? "*" };
      await route.fulfill({ status: 500, headers, json: { code: "XX000", message: "e2e failure" } });
    });
    await openNewProject(page);
    await box(page).fill(idea);
    await draftButton(page).click();

    await expect(page.getByText(/^Error creating project: /)).toBeVisible();
    await expect(box(page)).toHaveValue(idea);
    await expect(box(page)).toBeFocused();

    await page.unroute(create);
    await draftButton(page).click();
    await landedOnProtocol(page);
    await expect(waitLine(page)).toBeFocused();
    expect(server.posts.map((post) => post.text)).toEqual([idea]);
    expect(await adminSelect("projects", `name=eq.${encodeURIComponent(name)}&select=id`)).toHaveLength(1);
  });

  test("question, wait, document, by keyboard alone", async ({ page }) => {
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("draft keyboard"));
    await openProtocol(page);
    await tabTo(page, box(page));
    await page.keyboard.type(QUESTION);
    await tabTo(page, draftButton(page));
    await page.keyboard.press("Enter");

    await expect(waitLine(page)).toBeFocused();
    await expect(box(page)).toHaveCount(0);
    expect(server.posts.map((post) => post.text)).toEqual([QUESTION]);

    await finishDraft(page, server, token, projectId);
    // Focus goes from the wait to what came of it.
    await expect(doneLine(page)).toBeFocused();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(DRAFTED.review_title);
    await expect(page.getByLabel("Condition", { exact: true })).toHaveValue(DRAFTED.condition_studied);
    expect(server.posts).toHaveLength(1);
  });

  test("a section of the sidebar opens the document there, and the same one again scrolls back", async ({ page }) => {
    await draftRoute(page);
    await loginViaUi(page);
    await createProject(page, uniqueName("draft sections"));
    await openProtocol(page);
    const entry = (name: RegExp) => page.getByTestId("app-shell").getByRole("complementary").getByRole("button", { name });
    await entry(/^Methods/).click();
    const methods = page.getByRole("region", { name: "Methods", exact: true });
    await expect(methods).toBeInViewport();
    await expect(entry(/^Methods/)).toHaveAttribute("aria-current", "page");
    await page.getByRole("region", { name: "Research question", exact: true }).scrollIntoViewIfNeeded();
    await expect(entry(/^Research question/)).toHaveAttribute("aria-current", "page");
    await entry(/^Methods/).click();
    await expect(entry(/^Methods/)).toHaveAttribute("aria-current", "page");
    await expect(methods).toBeInViewport();
  });

  test("leaving during the draft and coming back shows the result", async ({ page }) => {
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("draft leave"));
    await openProtocol(page);
    await box(page).fill(QUESTION);
    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();

    // The server has the text: leaving asks nothing.
    await page.getByTestId("app-shell").getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/tab=overview/);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await finishDraft(page, server, token, projectId);

    await openProtocol(page);
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(DRAFTED.review_title);
    await expect(doneLine(page)).toBeVisible();
    expect(server.posts).toHaveLength(1);
  });

  test("a failed draft gives the text back", async ({ page }) => {
    const server = await draftRoute(page);
    await loginViaUi(page);
    await createProject(page, uniqueName("draft failed"));
    await openProtocol(page);
    await box(page).fill(QUESTION);
    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();

    server.end({ status: "failed", error_code: "TIMEOUT", input_text: QUESTION });
    await expect(tooLong(page)).toHaveText("The AI took too long. Your text is kept. You can start over.");
    await expect(box(page)).toHaveValue(QUESTION);

    // After a reload this browser holds nothing: the server gives the text back again.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await expect(box(page)).toHaveValue(QUESTION);
    await expect(tooLong(page)).toBeVisible();

    // Starting over is a new request, under the failed draft's own id.
    const failed = server.state.draft!.id;
    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();
    expect(server.posts.map((post) => post.text)).toEqual([QUESTION, QUESTION]);
    expect(server.posts[1].request_id).toBe(failed);
  });

  test("a phone: no sideways scroll, 44px targets", async ({ browser }) => {
    test.slow(); // many states, each measured settled, with the longest text
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    made.windows.add(context);
    const page = await context.newPage();
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    await dialogStates(page, (state) => expectFitsPhone(page, state, DIALOG));
    const projectId = await createProject(page, uniqueName("draft phone"));
    server.state = { ...server.state, engine_problem: "MISSING_API_KEY" };
    await page.goto(`/projects/${projectId}?tab=protocol`);
    await expect(page.getByText("Drafting needs an AI engine.")).toBeVisible();
    await expectFitsPhone(page, "no engine");

    server.state = { ...server.state, engine_problem: "PROTOCOL_DRAFT_LIMIT", limit_until: inFiveHours() };
    await page.reload();
    await expect(page.getByText(LIMIT)).toBeVisible();
    await expectFitsPhone(page, "limit");

    server.state = { ...server.state, engine_problem: null, limit_until: null };
    await page.reload();
    await box(page).fill(LONG_TEXT);
    await expect(draftButton(page)).toBeEnabled();
    await expectFitsPhone(page, "box");

    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();
    await expectFitsPhone(page, "wait");

    server.end({ status: "failed", error_code: "TIMEOUT", input_text: LONG_TEXT });
    await expect(tooLong(page)).toBeVisible();
    await expect(box(page)).toHaveValue(LONG_TEXT);
    await expectFitsPhone(page, "failure");

    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();
    await finishDraft(page, server, token, projectId);
    await expect(doneLine(page)).toBeVisible();
    await expectFitsPhone(page, "notice");
    await openReviewTypes(page);
    await expectFitsPhone(page, "review types", LIST);
  });

  test("axe is clean in light and dark", async ({ page }) => {
    test.slow();
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    /** The same state in both themes, back to light after. */
    const scanBoth = async (state: string, roots: string[] = PAGE) => {
      await settled(page);
      expect(await violations(page, roots), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page, roots), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    };
    await dialogStates(page, (state) => scanBoth(state, DIALOG));
    const projectId = await createProject(page, uniqueName("draft axe"));
    server.state = { ...server.state, engine_problem: "MISSING_API_KEY" };
    await openProtocol(page);
    await expect(page.getByText("Drafting needs an AI engine.")).toBeVisible();
    await scanBoth("no engine");

    server.state = { ...server.state, engine_problem: "PROTOCOL_DRAFT_LIMIT", limit_until: inFiveHours() };
    await page.reload();
    await expect(page.getByText(LIMIT)).toBeVisible();
    await scanBoth("limit");

    server.state = { ...server.state, engine_problem: null, limit_until: null };
    await page.reload();
    await expect(draftButton(page)).toBeEnabled();
    await scanBoth("box");

    await box(page).fill(QUESTION);
    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();
    await scanBoth("wait");

    server.end({ status: "failed", error_code: "TIMEOUT", input_text: QUESTION });
    await expect(tooLong(page)).toBeVisible();
    await scanBoth("failure");

    await draftButton(page).click();
    await expect(waitLine(page)).toBeVisible();
    await finishDraft(page, server, token, projectId);
    await expect(doneLine(page)).toBeVisible();
    await scanBoth("notice");
    await openReviewTypes(page);
    await scanBoth("review types", LIST);
  });
});
