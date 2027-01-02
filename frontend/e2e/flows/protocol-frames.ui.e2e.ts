/**
 * The review frames in a real browser: a new project with no type, choosing Scoping by keyboard,
 * confirming an old default from two windows, searching for existing reviews, a phone, and axe in both themes. Every test makes its own project. No outside site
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
import { arrowDownTo } from "../_fixtures/keyboard";
import { expectFitsPhone, settled } from "../_fixtures/phone";
import { saveOnPage } from "../_fixtures/protocol-final";
import { adminSelect, adminUpdate } from "../_fixtures/supabase-admin";

const TITLE = "Has it been reviewed already?";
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

/** A scoping review's page: the three elements it uses in view, the other three under "More details". */
async function expectScopingDocument(page: Page): Promise<void> {
  for (const label of ["Population", "Concept", "Context"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  await expect(eligibility(page).getByText("General criteria", { exact: true })).toBeVisible();
  for (const label of ["Comparator", "Outcome(s)", "Timing"]) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  await expect(moreDetails(eligibility(page))).toBeVisible();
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
  await saveOnPage(page);
  await expect(outside(page, /^OSF, for "heart failure a/)).toBeVisible();
  await look("long terms, scoping");

  await page.getByRole("tab", { name: "Criteria board", exact: true }).click();
  await expect(page.getByRole("region", { name: "Concept", exact: true })).toBeVisible();
  await look("board, closed");
  await moreDetails(page).click();
  await expect(page.getByRole("region", { name: "Comparator", exact: true })).toBeVisible();
  await look("board, with More details");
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
    await arrowDownTo(page, page.getByRole("option", { name: "Scoping review", exact: true }));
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

    await page.locator("header").getByRole("button", { name: /^Versions/ }).click();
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
