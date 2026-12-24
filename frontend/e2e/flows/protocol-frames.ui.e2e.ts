/**
 * The review frames in a real browser: a new project with no type, choosing Scoping by keyboard,
 * confirming an old default from two windows, searching for existing reviews, the page against the
 * previous API, a phone, and axe in both themes. Every test makes its own project. No outside site
 * is opened: each is answered here with an empty page and its address recorded. No model runs.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { adminSelect, adminUpdate } from "../_fixtures/supabase-admin";

type State = components["schemas"]["ProtocolDraftState"];
type Start = components["schemas"]["ProtocolDraftStart"];

const TITLE = "Has it been reviewed already?";
const QUESTION = "In adults with heart failure, what has been studied about remote care?";
const UNCONFIRMED = "Nobody has confirmed this yet";
const ON_SAVE = "The elements and what is left follow the new type once you save.";
const TERMS = '"heart failure" AND "telemonitoring"';
const OUTSIDE = [
  "pubmed.ncbi.nlm.nih.gov",
  "reviews.epistemonikos.org",
  "osf.io",
  "www.crd.york.ac.uk",
  "www.cochranelibrary.com",
];
const LONG_KEYWORDS = ["telemonitoring of patients discharged home after an acute decompensation", "remote care"];
/** With a word no line holds: the terms and the OSF link must break it. */
const LONG_CONDITION = `heart failure ${"a".repeat(90)}`;
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PAGE = ["main", "header"];
const LIST = ["[role='listbox']"];

test.afterEach(removeMade);

const documentUrl = (projectId: string) => `/projects/${projectId}?tab=protocol`;

/** Outside sites of a context are answered with an empty page; the addresses asked for are returned. */
async function keepOutside(context: BrowserContext): Promise<string[]> {
  const asked: string[] = [];
  await context.route(
    (url) => OUTSIDE.includes(url.hostname),
    async (route) => {
      asked.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Outside</title>" });
    },
  );
  return asked;
}

/** The document of a protocol nobody has written yet, opened by hand. */
async function openByHand(page: Page, projectId: string): Promise<void> {
  await page.goto(documentUrl(projectId));
  // A cold dev server compiles the project route on its first visit.
  await page.getByRole("button", { name: "Fill it in myself" }).click({ timeout: 30_000 });
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
}

const typeField = (page: Page): Locator => page.getByRole("combobox", { name: "Review type" });
const similar = (page: Page): Locator => page.getByLabel("Similar reviews", { exact: true });
const block = (page: Page): Locator => page.getByRole("group", { name: TITLE });
const outside = (page: Page, name: RegExp): Locator => block(page).getByRole("link", { name });
const addCheck = (page: Page): Locator => page.getByRole("button", { name: "Add today's check" });
const confirmButton = (page: Page): Locator => page.getByRole("button", { name: "Confirm Other", exact: true });
const eligibility = (page: Page): Locator => page.getByRole("region", { name: "Eligibility", exact: true });
const moreDetails = (scope: Page | Locator): Locator => scope.getByRole("button", { name: /^More details/ });

async function addKeyword(page: Page, keyword: string): Promise<void> {
  const input = page.locator("#protocol-review_keywords");
  await input.fill(keyword);
  await input.press("Enter");
}

/** Press Tab (or Shift+Tab) until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeEnabled();
  for (let presses = 0; presses < 120; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

/** ArrowDown in an open list until the option has the focus; the list moves it in a timer. */
async function arrowTo(page: Page, option: Locator): Promise<void> {
  await expect(page.locator('[role="option"]:focus')).toBeVisible();
  for (let presses = 0; presses < 10; presses++) {
    if (await option.evaluate((element) => element === document.activeElement)) return;
    const before = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction((last) => document.activeElement !== last, before, { timeout: 10_000 });
  }
  await expect(option, "ArrowDown never reached it").toBeFocused();
}

async function save(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save changes" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** A scoping review's page: the three elements it uses in view, the other three under "More details". */
async function expectScopingDocument(page: Page): Promise<void> {
  for (const label of ["Population", "Concept", "Context"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  await expect(eligibility(page).getByText("General criteria", { exact: true })).toBeVisible();
  for (const label of ["Comparator", "Outcome(s)", "Timing"]) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  await expect(moreDetails(eligibility(page))).toBeVisible();
}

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

/**
 * Nothing scrolls sideways, the project view's scroller included, and every visible button's, link's and option's hit box under these
 * roots, the transparent `::after` box of ui/touch.ts included, is 44px both ways. The page scrolls
 * inside its own `main`, so the document never gets wider: no `main` may be wider than its own box,
 * nor may a list, which is portalled and clipped. The board's columns scroll sideways in their own
 * container on purpose, which is neither.
 */
async function expectFitsPhone(page: Page, where: string, roots: string[]): Promise<void> {
  await settled(page);
  const found = await page.evaluate((scopes) => {
    const small: string[] = [];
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
    const measured = [...document.querySelectorAll(scopes.join(","))];
    // The project view's own scroller, which holds the board too.
    const view = [...document.querySelectorAll("div.flex-col > div.flex-1.overflow-y-auto")];
    const overflowing = [...view, ...document.querySelectorAll("main, [role='listbox']")]
      .filter((root) => root.scrollWidth > root.clientWidth)
      .map((root) => `${root.tagName}: ${root.scrollWidth} > ${root.clientWidth}`);
    return { small, overflowing, views: view.length, roots: measured.length, wider: document.documentElement.scrollWidth - window.innerWidth };
  }, roots);
  expect(found.views, `${where}: the project view's scroller`).toBe(1);
  expect(found.roots, `${where}: nothing to measure`).toBeGreaterThan(0);
  expect(found.wider, `${where}: pixels wider than the screen`).toBeLessThanOrEqual(0);
  expect(found.overflowing, `${where}: wider than its own box`).toEqual([]);
  expect(found.small, `${where}: targets under 44px`).toEqual([]);
}

/**
 * The states this slice adds, each given to `look`: the type list open, a type nobody confirmed, the
 * links, long terms, and the scoping board with "More details" closed and open.
 */
async function frameStates(page: Page, label: string, look: (state: string, roots?: string[]) => Promise<void>): Promise<void> {
  const projectId = await createProject(page, uniqueName(label));
  await adminUpdate("projects", `id=eq.${projectId}`, { review_type: "other" });
  await openByHand(page, projectId);
  await expect(page.getByText(UNCONFIRMED)).toBeVisible();
  await look("unconfirmed");

  await typeField(page).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await look("type list", LIST);
  await page.getByRole("option", { name: "Scoping review", exact: true }).click();

  await page.getByLabel("Condition", { exact: true }).fill("heart failure");
  await addKeyword(page, "telemonitoring");
  await expect(block(page).getByText(TERMS, { exact: true })).toBeVisible();
  await look("links");

  await page.getByLabel("Condition", { exact: true }).fill(LONG_CONDITION);
  for (const keyword of LONG_KEYWORDS) await addKeyword(page, keyword);
  await save(page);
  await expect(outside(page, /^OSF, for "heart failure a/)).toBeVisible();
  await look("long terms, scoping");

  await page.getByRole("tab", { name: "Criteria board", exact: true }).click();
  await expect(page.getByRole("region", { name: "Concept", exact: true })).toBeVisible();
  await look("board, closed");
  await moreDetails(page).click();
  await expect(page.getByRole("region", { name: "Comparator", exact: true })).toBeVisible();
  await look("board, with More details");
}

/** The draft route of one page: a start runs until the test ends it. */
async function draftRoute(page: Page) {
  const server = {
    state: { engine_problem: null, engine: null, limit_until: null, draft: null, kept: null } as State,
    posts: [] as Start[],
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
          source: "idea",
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

/** The protocol as the previous API reads and saves it: none of what announces the frames. */
async function previousApi(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/, async (route) => {
    if (!["GET", "PATCH"].includes(route.request().method())) return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { data?: { review_type_chosen?: boolean; more_slots?: string[]; labels?: Record<string, string> } };
    delete body.data?.review_type_chosen;
    delete body.data?.more_slots;
    delete body.data?.labels?.condition_studied;
    await route.fulfill({ response, json: body });
  });
}

test.describe("Review frames", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });
  // Each case makes a project through the UI before it begins.
  test.beforeEach(() => test.slow());

  test("a new project has no type; choosing Scoping by keyboard alone changes page and board", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("frames scoping"));
    expect(await adminSelect("projects", `id=eq.${projectId}&select=review_type`)).toEqual([{ review_type: null }]);
    await openByHand(page, projectId);
    await expect(page.getByLabel("Review question", { exact: true })).toBeFocused();
    await expect(typeField(page)).toHaveText("Choose the review type");
    await expect(page.getByText(UNCONFIRMED)).toHaveCount(0);

    await tabTo(page, typeField(page));
    await page.keyboard.press("Enter");
    await arrowTo(page, page.getByRole("option", { name: "Scoping review", exact: true }));
    await page.keyboard.press("Enter");
    await expect(typeField(page)).toBeFocused();
    await expect(page.getByText(ON_SAVE)).toBeVisible();
    // Only chosen: nothing moves yet.
    await expect(page.getByLabel("Comparator", { exact: true })).toBeVisible();

    await tabTo(page, page.getByRole("button", { name: "Save", exact: true }), "Shift+Tab");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Save changes" });
    await tabTo(page, dialog.getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expectScopingDocument(page);

    await tabTo(page, moreDetails(eligibility(page)));
    await page.keyboard.press("Enter");
    for (const label of ["Comparator", "Outcome(s)", "Timing"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();

    await page.reload();
    await expectScopingDocument(page);
    await expect(typeField(page)).toHaveText("Scoping review");

    await tabTo(page, page.getByRole("tab", { name: "Criteria board", exact: true }));
    await page.keyboard.press("Enter");
    for (const name of ["Population", "Concept", "Context", "General criteria"]) {
      await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("region", { name: "Comparator", exact: true })).toHaveCount(0);
    await tabTo(page, moreDetails(page));
    await page.keyboard.press("Enter");
    for (const name of ["Comparator", "Outcome(s)", "Timing"]) {
      await expect(page.getByRole("region", { name, exact: true })).toBeAttached();
    }
  });

  test("an old default is confirmed once, from two windows", async ({ page, browser }) => {
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("frames confirm"));
    // Set before any version exists: a later change from outside would count as somebody's choice.
    await adminUpdate("projects", `id=eq.${projectId}`, { review_type: "other" });
    await openByHand(page, projectId);

    const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl });
    made.windows.add(context);
    const other = await context.newPage();
    await loginViaUi(other);
    await openByHand(other, projectId);

    for (const window of [page, other]) {
      await expect(window.getByText(UNCONFIRMED)).toBeVisible();
      await expect(confirmButton(window)).toBeVisible();
    }
    await Promise.all([confirmButton(page).click(), confirmButton(other).click()]);
    for (const window of [page, other]) {
      await expect(confirmButton(window)).toHaveCount(0);
      await expect(window.getByText(UNCONFIRMED)).toHaveCount(0);
      await expect(typeField(window)).toHaveText("Other");
    }

    const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol/versions`;
    const response = await page.request.get(url, { headers: authHeaders(token, createTraceId("e2e-frames")) });
    expect(response.ok(), await response.text()).toBe(true);
    const items = (await response.json()).data.items as components["schemas"]["ProtocolVersionRead"][];
    expect(items.filter((version) => version.changed_fields.includes("review_type"))).toHaveLength(1);

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: /^Versions/ }).click();
    await expect(
      page.getByRole("dialog", { name: "Versions" }).getByText("The review type was confirmed: Other. No text changed."),
    ).toBeVisible();
  });

  test("the terms go out on the click only, and today's check waits for the person", async ({ page }) => {
    const context = page.context();
    const asked = await keepOutside(context);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("frames search"));
    await openByHand(page, projectId);
    await expect(block(page).getByRole("link")).toHaveCount(0);

    /** Requests of the page, to anybody, that carry a term. Nothing is saved in this test. */
    const carrying: string[] = [];
    context.on("request", (request) => {
      if (`${request.url()} ${request.postData() ?? ""}`.includes("telemonitoring")) carrying.push(request.url());
    });
    await page.getByLabel("Condition", { exact: true }).fill("heart failure");
    await addKeyword(page, "telemonitoring");
    await expect(block(page).getByText(TERMS, { exact: true })).toBeVisible();
    await outside(page, /^PubMed reviews/).hover();
    await expect(similar(page)).toHaveValue("");
    await settled(page);
    expect(asked).toEqual([]);
    expect(carrying).toEqual([]);

    const open = async (name: RegExp): Promise<URL> => {
      const [opened] = await Promise.all([context.waitForEvent("page"), outside(page, name).click()]);
      await opened.waitForLoadState();
      const address = new URL(opened.url());
      await opened.close();
      return address;
    };
    const pubmed = await open(/^PubMed reviews/);
    expect(pubmed.hostname).toBe("pubmed.ncbi.nlm.nih.gov");
    expect(pubmed.searchParams.get("term")).toBe(TERMS);
    expect(asked).toHaveLength(1);
    const prospero = await open(/^PROSPERO/);
    expect(prospero.href).toBe("https://www.crd.york.ac.uk/PROSPERO/search");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(TERMS);

    await addCheck(page).click();
    const today = await page.evaluate(() => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
    const start = `${today}. Terms: ${TERMS}\nWhere I looked: `;
    await expect(similar(page)).toHaveValue(`${start}\nWhat I found: `);
    await expect(similar(page)).toBeFocused();
    await page.keyboard.type("PubMed");
    await expect(similar(page)).toHaveValue(`${start}PubMed\nWhat I found: `);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    // Unsaved: nothing of it is stored.
    const [stored] = await adminSelect("projects", `id=eq.${projectId}&select=*`);
    expect(JSON.stringify(stored)).not.toContain("Where I looked");
  });

  test("against the previous API nothing new is offered, and drafting and saving work", async ({ page }) => {
    const server = await draftRoute(page);
    await previousApi(page);
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("frames previous"));
    await adminUpdate("projects", `id=eq.${projectId}`, { review_type: "diagnostic" });
    await page.goto(documentUrl(projectId));
    await page.getByLabel("Your question or idea").fill(QUESTION, { timeout: 30_000 });
    await page.getByRole("button", { name: "Draft my protocol" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Drafting your protocol." })).toBeVisible();
    expect(server.posts.map((post) => post.text)).toEqual([QUESTION]);

    // What the run does when it succeeds, written through the real save; then the draft is done.
    const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol`;
    const headers = authHeaders(token, createTraceId("e2e-frames"));
    const read = await page.request.get(url, { headers });
    expect(read.ok(), await read.text()).toBe(true);
    const fields = { review_title: "Drafted title", condition_studied: "Heart failure" };
    const saved = await page.request.patch(url, { headers, data: { base_version: (await read.json()).data.base_version, fields } });
    expect(saved.ok(), await saved.text()).toBe(true);
    server.state = {
      ...server.state,
      draft: { ...server.state.draft!, status: "done", version: (await saved.json()).data.version, filled: Object.keys(fields) },
    };

    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(fields.review_title);
    await expect(page.getByLabel("Condition", { exact: true })).toHaveValue(fields.condition_studied);
    const nothingNew = async () => {
      await expect(similar(page)).toBeVisible();
      await expect(block(page)).toHaveCount(0);
      await expect(page.getByText(UNCONFIRMED)).toHaveCount(0);
      // All six elements in view, under the diagnostic review's names.
      for (const label of ["Population", "Index test", "Reference standard", "Outcome(s)", "Timing", "Setting and intended use"]) {
        await expect(page.getByLabel(label, { exact: true })).toBeVisible();
      }
      await expect(page.getByLabel("Target condition")).toHaveCount(0);
    };
    await nothingNew();
    await typeField(page).click();
    await expect(page.getByRole("option")).toHaveCount(6);
    await expect(page.getByRole("option", { name: "Scoping review" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.getByLabel("Title", { exact: true }).fill("Saved by hand");
    await save(page);
    await expect(page.getByText(/^Saved as v\d+$/)).toBeVisible();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Saved by hand");
    await nothingNew();
  });

  test("a phone: no sideways scroll, 44px targets", async ({ browser }) => {
    test.slow();
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    made.windows.add(context);
    const page = await context.newPage();
    await loginViaUi(page);
    await frameStates(page, "frames phone", (state, roots = PAGE) => expectFitsPhone(page, state, roots));
  });

  test("axe is clean in light and dark", async ({ page }) => {
    test.slow();
    await loginViaUi(page);
    await frameStates(page, "frames axe", async (state, roots = PAGE) => {
      await settled(page);
      expect(await violations(page, roots), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page, roots), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    });
  });
});
