/**
 * The AI draft of a protocol in a real browser: from a question to the drafted document by keyboard,
 * leaving while it runs, a failed draft, a phone, and axe in both themes. No model runs: the draft
 * route alone is answered here, and what a draft would write goes in through the real protocol save,
 * so the page reads real data. Every test makes its own project through "New Project".
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { adminDelete } from "../_fixtures/supabase-admin";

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

const made = { names: new Set<string>(), ids: new Set<string>(), windows: new Set<BrowserContext>() };

test.afterEach(async () => {
  for (const context of made.windows) await context.close().catch(() => undefined);
  for (const id of made.ids) await adminDelete("projects", `id=eq.${id}`).catch(() => undefined);
  // A case that failed between "Create Project" and the address changing knows the name only.
  for (const name of made.names) await adminDelete("projects", `name=eq.${encodeURIComponent(name)}`).catch(() => undefined);
  made.windows.clear();
  made.ids.clear();
  made.names.clear();
});

/**
 * The draft route of one page, answered from `state`, which a test changes as the run goes on. A
 * start is recorded and answered as the server does: its draft running, under its request id.
 */
async function draftRoute(page: Page) {
  const server = {
    state: { engine_problem: null, engine: null, limit_until: null, draft: null, kept: null } as State,
    posts: [] as Start[],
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
      server.state = {
        ...server.state,
        draft: {
          id: crypto.randomUUID(),
          request_id: start.request_id,
          status: "running",
          source: start.text.length < 1000 ? "idea" : "protocol",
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

async function createProject(page: Page, label: string): Promise<string> {
  const name = `E2E draft ${label} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  made.names.add(name);
  await page.getByRole("button", { name: "New Project" }).first().click();
  await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(name);
  await page.getByRole("button", { name: "Create Project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  const projectId = /\/projects\/([0-9a-f-]{36})$/.exec(page.url())![1];
  made.ids.add(projectId);
  return projectId;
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

/** What axe finds on the page's own surface, as readable lines. The rail around it is the shell's. */
async function violations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).include("main").include("header").withTags(AXE_TAGS).analyze();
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
 * Nothing scrolls sideways, and every visible button's and link's hit box in the page and its bar,
 * the transparent `::after` box of ui/touch.ts included, is 44px both ways.
 */
async function expectFitsPhone(page: Page, where: string): Promise<void> {
  await settled(page);
  const found = await page.evaluate(() => {
    const small: string[] = [];
    for (const element of document.querySelectorAll(":is(main, header) :is(button, a[href], [role='button'])")) {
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
    return { small, wider: document.documentElement.scrollWidth - window.innerWidth };
  });
  expect(found.wider, `${where}: pixels wider than the screen`).toBeLessThanOrEqual(0);
  expect(found.small, `${where}: targets under 44px`).toEqual([]);
}

test.describe("Protocol draft", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });

  test("question, wait, document, by keyboard alone", async ({ page }) => {
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    const projectId = await createProject(page, "keyboard");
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
    await createProject(page, "sections");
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
    const projectId = await createProject(page, "leave");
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
    await createProject(page, "failed");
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
    test.slow(); // five states, each measured settled, with the longest text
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
    const projectId = await createProject(page, "phone");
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
  });

  test("axe is clean in light and dark", async ({ page }) => {
    test.slow();
    const server = await draftRoute(page);
    const token = await loginViaUi(page);
    const projectId = await createProject(page, "axe");
    /** The same state in both themes, back to light after. */
    const scanBoth = async (state: string) => {
      await settled(page);
      expect(await violations(page), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    };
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
  });
});
