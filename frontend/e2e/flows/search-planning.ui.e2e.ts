/**
 * The search planned in the protocol, in a real browser: a strategy built and saved to the protocol,
 * what the protocol already held asked about first, a run that leaves the page's edits alone, the old
 * addresses, and a viewer. The strategy, the protocol and the save between them are the real API; what
 * would ask PubMed is answered by the test. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { box } from "../_fixtures/draft-route";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { VIEWER_EMAIL } from "../_fixtures/fixture-ids";
import { createProject, removeMade, uniqueName } from "../_fixtures/new-project";
import { savedProject, stored, windowOf, type Seat } from "../_fixtures/protocol-final";
import { pubmedRoute } from "../_fixtures/pubmed-route";

type Strategy = components["schemas"]["StrategyRead"];

/** Words found nowhere else, so that a leak of them is told from the app's own text. */
const CONCEPT = "Zebrafish monitoring";
const TERM = "quokka telemetry";
const TYPED = "We will also read the lists of references.";

test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 900 } });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const shell = (page: Page): Locator => page.getByTestId("app-shell");
/** An entry of the sidebar; a count of what is left may follow its name. */
const entry = (page: Page, name: RegExp): Locator => shell(page).getByRole("complementary").getByRole("button", { name });
const saveToProtocol = (page: Page): Locator => page.getByRole("button", { name: "Save to protocol", exact: true });
const total = (page: Page): Locator => page.getByText(/^1,234 records on /);
const line = (page: Page, text: string): Locator => page.getByText(text, { exact: true });
const strategyField = (page: Page): Locator => page.getByRole("textbox", { name: "Search strategy", exact: true });

/** What the person wrote in the strategy is in no address and in no storage of the browser. */
async function expectNothingLeaked(page: Page): Promise<void> {
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]));
  for (const text of [CONCEPT, TERM]) {
    expect(decodeURIComponent(page.url().replaceAll("+", " ")).toLowerCase()).not.toContain(text.toLowerCase());
    expect(kept.toLowerCase()).not.toContain(text.toLowerCase());
  }
}

/** A strategy of one concept, saved through the real API; `from` limits it to later dates. Then the page is loaded
 * again: its first read may have left before the save, and would answer that there is no strategy. */
async function saveStrategy({ page, token, projectId }: Seat, from: string | null = null): Promise<Strategy> {
  const response = await page.request.put(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/search-strategy`, {
    headers: authHeaders(token, createTraceId("e2e-search")),
    data: {
      row_version: null,
      document: {
        version: 1,
        mode: "blocks",
        concepts: [{ id: crypto.randomUUID(), name: CONCEPT, element: null, terms: [{ kind: "word", text: TERM }] }],
        limits: { dates: from && { from_date: from, to_date: null, reason: "The device was new then." } },
        known_articles: [],
        reused: [],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = (await response.json()) as { data: Strategy };
  await page.reload();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible({ timeout: 30_000 });
  return data;
}

/** Each save of the strategy to the protocol that the page sends. */
function savesSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/protocol/search")) sent.push(request.url());
  });
  return sent;
}

test("build, save to protocol, and the start box is still offered", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  const { checks } = await pubmedRoute(page);
  const token = await loginViaUi(page);
  const projectId = await createProject(page, uniqueName("search build"));
  await expect(entry(page, /^Search/)).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await expect(page).toHaveURL(/tab=protocol&protocolTab=search/);
  await expect(entry(page, /^Search/)).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "Build a search" }).click();
  await page.getByRole("textbox", { name: "Concept name" }).fill(CONCEPT);
  const concept = page.getByRole("group", { name: CONCEPT, exact: true });
  await concept.getByRole("textbox", { name: "Add a word or a phrase" }).fill(TERM);
  await page.keyboard.press("Enter");
  await expect(concept.getByRole("button", { name: `Remove ${TERM}` })).toBeVisible();
  await expect(line(page, "Saved")).toBeVisible();
  await expect(total(page)).toBeVisible();
  expect(checks.at(-1)).toContain(TERM);
  await expect(line(page, "Not in the protocol yet")).toBeVisible();

  await page.getByRole("button", { name: "Edit where and when to search" }).click();
  const panel = page.getByRole("dialog", { name: "Where and when to search" });
  await panel.getByRole("textbox", { name: "Databases" }).fill("Embase");
  await page.keyboard.press("Enter");
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("definition").filter({ hasText: "Embase" })).toBeVisible();

  await expect(saveToProtocol(page)).toBeEnabled();
  await saveToProtocol(page).click();
  await expect(line(page, "Saved to the protocol.")).toBeVisible();
  await expect(line(page, "Same as the protocol")).toBeVisible();
  await expect(line(page, "Nothing to save.")).toBeVisible();
  // Off, and still able to hold the focus.
  await expect(saveToProtocol(page)).toBeDisabled();
  await expect(saveToProtocol(page)).toBeFocused();
  // The database went with it: the page has nothing left to save.
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expectNothingLeaked(page);

  await entry(page, /^Research question/).click();
  await expect(box(page)).toBeVisible();
  await page.getByRole("button", { name: "Fill it in myself" }).click();
  await expect(page.getByRole("region", { name: "Searches", exact: true })).toBeVisible();
  await expect(strategyField(page)).toHaveValue(new RegExp(TERM));
  await expect(line(page, "Same as the working strategy")).toBeVisible();
  const { document } = await stored({ page, token, projectId });
  expect(JSON.stringify(document)).toContain("Embase");
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("a text and a date typed in the protocol are asked about", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search typed", {
    review_title: "Base title",
    search_strategy: TYPED,
    "protocol_metadata.search_date_from": "2010-01-01",
  });
  const { query_text: query } = await saveStrategy(seat, "2015-01-01");
  const sent = savesSent(page);
  await entry(page, /^Search/).click();
  await expect(line(page, "Different from the protocol")).toBeVisible();
  await expect(saveToProtocol(page)).toBeEnabled();
  await saveToProtocol(page).click();

  /** What the protocol has of a field and what would be written, as the dialog shows them. */
  const expectRow = async (dialog: Locator, field: string, now: string, next: string) => {
    const row = dialog.getByRole("group", { name: field, exact: true });
    await expect(row.getByRole("group", { name: "Now", exact: true })).toContainText(now);
    await expect(row.getByRole("group", { name: "New", exact: true })).toContainText(next);
  };
  const values = page.getByRole("dialog", { name: "The protocol has other values" });
  await expectRow(values, "Search from", "2010-01-01", "2015-01-01");
  await expect(values.getByRole("group", { name: "Search strategy", exact: true })).toHaveCount(0);
  expect(sent, "nothing is sent before the answer").toHaveLength(0);
  await values.getByRole("button", { name: "Replace" }).click();

  const text = page.getByRole("dialog", { name: "The protocol already has a search strategy" });
  // The first question still fades out: Enter must not answer the second with its Replace.
  await expect(text.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await expectRow(text, "Search strategy", TYPED, TERM);
  await expectRow(text, "Search from", "2010-01-01", "2015-01-01");
  expect(sent).toHaveLength(1);
  await text.getByRole("button", { name: "Keep the text and add the query" }).click();
  await expect(text).toHaveCount(0);
  await expect(line(page, "Saved to the protocol.")).toBeVisible();
  expect(sent).toHaveLength(2);

  await entry(page, /^Research question/).click();
  await expect(page.getByLabel("Search from", { exact: true })).toHaveValue("2015-01-01");
  // The text stays, first; then the query, under its own heading.
  await expect(strategyField(page)).toHaveValue(`${TYPED}\n\nPubMed strategy:\n${query}`);
  await expect(line(page, "Same as the working strategy")).toBeVisible();
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("a run stays, and Go to Sources asks about a title edit", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  const { runs } = await pubmedRoute(page);
  const seat = await savedProject(page, "search run", { review_title: "Base title" });
  const strategy = await saveStrategy(seat);
  await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
  await entry(page, /^Search/).click();
  await page.getByRole("button", { name: "Run and import 1,234 records" }).click();
  await expect(line(page, "Search saved")).toBeVisible();
  await expect(page).toHaveURL(/protocolTab=search/);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ query_text: strategy.query_text, strategy_version: strategy.row_version });

  await page.getByRole("button", { name: "Go to Sources" }).click();
  const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(ask).toHaveCount(0);
  await expect(page).toHaveURL(/protocolTab=search/);
  await expect(line(page, "Search saved")).toBeVisible();
  await expectNothingLeaked(page);

  await entry(page, /^Research question/).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Unsaved title");
  expect((await stored(seat)).document).toMatchObject({ review_title: "Base title" });
  await expectNothingLeaked(page);
  watcher.assertNone();
});

const records = (page: Page): Locator => page.getByRole("region", { name: "Records", exact: true });
const press = (page: Page, name: string): Locator => records(page).getByRole("button", { name, exact: true });
/** The row of the record with this number; its accessible name goes on with the journal and the year. */
const row = (page: Page, n: number, order: "best" | "random"): Locator =>
  records(page).getByRole("button", { name: new RegExp(`^Record ${n}, ${order} order`) });

/** A dimmed list has its titles in the ink of the journal and the year. */
const titleIsMuted = (page: Page): Promise<boolean> =>
  records(page)
    .getByRole("listitem")
    .first()
    .getByRole("button")
    .evaluate((button) => {
      const lines = [...button.querySelectorAll("span")].filter((span) => span.childElementCount === 0);
      const [title, source] = lines.map((line) => getComputedStyle(line).color);
      return title === source;
    });

async function paneViolations(page: Page): Promise<string[]> {
  // A change of theme fades the buttons: a colour read half way is of neither theme.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((one) => one instanceof CSSTransition).length)).toBe(0);
  const result = await new AxeBuilder({ page })
    .include("main aside")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`);
}

/** The elements around the records, the page included, that are wider than what holds them. */
const sideways = (page: Page): Promise<string[]> =>
  records(page).evaluate((section) => {
    const wide: string[] = [];
    for (let element: Element | null = section; element; element = element.parentElement) {
      if (element.scrollWidth > element.clientWidth) wide.push(`${element.tagName} ${element.className}`);
    }
    return wide;
  });

test("reads records of the strategy", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  const asked = await pubmedRoute(page);
  const seat = await savedProject(page, "search records", { review_title: "Base title" });
  const { query_text: query } = await saveStrategy(seat);
  await entry(page, /^Search/).click();
  await expect(total(page)).toBeVisible({ timeout: 30_000 });
  await expect(press(page, "Best match")).toHaveAttribute("aria-pressed", "false");
  expect(asked.records, "nothing is asked until an order is chosen").toEqual([]);

  await press(page, "Best match").click();
  await expect(line(page, "Records 1 to 10 of 1,234")).toBeVisible();
  await expect(records(page).getByRole("listitem")).toHaveCount(10);
  expect(asked.records).toEqual([{ query_text: query, order: "best", page: 0 }]);
  await row(page, 1, "best").click();
  await row(page, 2, "best").click();
  await expect(row(page, 1, "best")).toHaveAttribute("aria-expanded", "true");
  await expect(records(page).getByRole("heading", { name: "METHODS" })).toBeVisible();
  await expect(records(page).getByText("One plain paragraph of record 2.", { exact: true })).toBeVisible();
  await expect(records(page).getByText("No abstract available")).toHaveCount(0);
  await row(page, 4, "best").click();
  await expect(records(page).getByText("No abstract available")).toBeVisible();

  await press(page, "Another 10").click();
  await expect(line(page, "Records 11 to 20 of 1,234")).toBeVisible();
  await expect(row(page, 11, "best")).toHaveAttribute("aria-expanded", "false");
  await expect(press(page, "Another 10")).toBeFocused();
  await press(page, "Random 10").click();
  await expect(line(page, "Random records 1 to 10 of 1,234")).toBeVisible();
  await expect(row(page, 1, "random")).toBeVisible();
  // A later page, so that the edited query is seen to start at its first.
  await press(page, "Another 10").click();
  await expect(line(page, "Random records 11 to 20 of 1,234")).toBeVisible();
  expect(asked.records.at(-1)).toMatchObject({ order: "random", page: 1 });

  // The check of the edited query waits, so that the earlier list can be read.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/projects/*/searches/pubmed/check", async (route) => {
    await held;
    await route.fallback();
  });
  const before = asked.records.length;
  const concept = page.getByRole("group", { name: CONCEPT, exact: true });
  await concept.getByRole("textbox", { name: "Add a word or a phrase" }).fill("numbat tracking");
  await page.keyboard.press("Enter");
  await expect(records(page).getByText("This result is about an earlier query.")).toBeVisible();
  await expect.poll(() => titleIsMuted(page)).toBe(true);
  // Dimmed, and still readable, with an abstract open too.
  await row(page, 11, "random").click();
  expect(await paneViolations(page), "dimmed, light").toEqual([]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  expect(await paneViolations(page), "dimmed, dark").toEqual([]);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(press(page, "Best match")).toHaveAttribute("aria-disabled", "true");
  await expect(line(page, "Saved")).toBeVisible();
  expect(asked.records).toHaveLength(before);
  release();
  await expect(records(page).getByText("This result is about an earlier query.")).toHaveCount(0);
  await expect.poll(() => titleIsMuted(page)).toBe(false);
  await expect(line(page, "Random records 1 to 10 of 1,234")).toBeVisible();
  const next = asked.records.at(-1)!;
  expect(next).toMatchObject({ order: "random", page: 0 });
  expect(next.query_text).toContain("numbat tracking");

  // By keyboard alone.
  await press(page, "Best match").focus();
  const sent = asked.records.length;
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Tab");
  await expect(press(page, "Random 10")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+Tab");
  await expect(press(page, "Best match")).toBeFocused();
  expect(asked.records, "an arrow key sends no request").toHaveLength(sent);
  await page.keyboard.press("Enter");
  await expect(line(page, "Records 1 to 10 of 1,234")).toBeVisible();
  await expect(press(page, "Best match")).toBeFocused();
  for (const stop of [press(page, "Random 10"), press(page, "Another 10"), row(page, 1, "best")]) {
    await page.keyboard.press("Tab");
    await expect(stop).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(row(page, 1, "best")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(records(page).getByRole("link", { name: "Open in PubMed" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(records(page).getByRole("link", { name: "DOI 10.1000/test.1" })).toBeFocused();

  // With the long title and its abstract open too.
  await row(page, 3, "best").click();
  expect(await paneViolations(page), "light").toEqual([]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  expect(await paneViolations(page), "dark").toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row(page, 3, "best")).toBeVisible();
  await expect.poll(() => sideways(page)).toEqual([]);
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("the old link opens Search", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search old link", { review_title: "Base title" });
  await saveStrategy(seat);
  await page.goto(`/projects/${seat.projectId}?tab=search&searchTab=strategy`);
  await expect(page.getByRole("group", { name: CONCEPT, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/tab=protocol&protocolTab=search$/);
  await expect(entry(page, /^Search/)).toHaveAttribute("aria-current", "page");
  await expectNothingLeaked(page);

  await page.goto(`/projects/${seat.projectId}?tab=search&searchPanel=paste`);
  await expect(page.getByRole("textbox", { name: "PubMed query", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/tab=search/);
  await expect(entry(page, /^Sources/)).toHaveAttribute("aria-current", "page");
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("a viewer reads", async ({ page, browser }) => {
  const seat = await savedProject(page, "search viewer", { review_title: "Base title" });
  await saveStrategy(seat);
  const { page: viewer } = await windowOf(browser, seat.projectId, VIEWER_EMAIL, "viewer");
  const watcher = watchConsoleErrors(viewer);
  const { runs, checks, records: read } = await pubmedRoute(viewer);
  const counted: string[] = [];
  viewer.on("request", (request) => {
    if (request.url().endsWith("/term-counts")) counted.push(request.url());
  });
  await entry(viewer, /^Search/).click();
  await expect(viewer.getByRole("heading", { name: CONCEPT })).toBeVisible();
  await expect(viewer.getByRole("group", { name: CONCEPT, exact: true })).toContainText(TERM);
  await expect(line(viewer, "Only reviewers and managers can check PubMed.")).toBeVisible();
  await expect(line(viewer, "You can read the strategy. Only reviewers and managers can change it.")).toBeVisible();
  await expect(line(viewer, "A manager saves this to the protocol.")).toBeVisible();
  // The last of its reads: whatever the page would ask by itself was asked with it.
  await expect(line(viewer, "Not in the protocol yet")).toBeVisible();
  await expect(saveToProtocol(viewer)).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Edit where and when to search" })).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: /^Run and import/ })).toHaveCount(0);
  await expect(total(viewer)).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Best match", exact: true })).toHaveCount(0);
  expect({ runs, checks, counted, read }).toEqual({ runs: [], checks: [], counted: [], read: [] });
  await expectNothingLeaked(viewer);
  watcher.assertNone();
});
