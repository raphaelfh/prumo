/**
 * The search planned in the protocol, in a real browser: a strategy built and saved to the protocol,
 * what the protocol already held asked about first, a run that leaves the page's edits alone, the old
 * addresses, the concepts by keyboard alone and on a phone, and a viewer. The strategy, the protocol
 * and the save between them are the real API; what would ask PubMed is answered by the test. Every
 * test makes its own project.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { box, PAGE, setTheme, tabTo, violations } from "../_fixtures/draft-route";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { VIEWER_EMAIL } from "../_fixtures/fixture-ids";
import { createProject, removeMade, uniqueName } from "../_fixtures/new-project";
import { expectFitsPhone, settled, touchPage } from "../_fixtures/phone";
import { savedProject, stored, windowOf, type Seat } from "../_fixtures/protocol-final";
import { pubmedRoute } from "../_fixtures/pubmed-route";

type Strategy = components["schemas"]["StrategyRead"];

/** Words found nowhere else, so that a leak of them is told from the app's own text. */
const CONCEPT = "Zebrafish monitoring";
const TERM = "quokka telemetry";
const SECOND = "Burrow depth";
const SECOND_TERM = "wombat tunnel";
const THIRD = "Pouch young";
const THIRD_TERM = "bilby joey";
const REVIEWER = "Philippa Quill";
const NOTE = "Look at the spelling of the second name.";
const TYPED = "We will also read the lists of references.";

test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 900 } });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const shell = (page: Page): Locator => page.getByTestId("app-shell");
/** An entry of the sidebar; a count of what is left may follow its name. */
const entry = (page: Page, name: RegExp): Locator => shell(page).getByRole("complementary").getByRole("button", { name });
const group = (page: Page, name: string): Locator => page.getByRole("group", { name, exact: true });
/** The header of the concept at this place, from 1: a button that opens and closes it. */
const header = (page: Page, number: number): Locator => page.getByRole("button", { name: new RegExp(`^Concept ${number} `) });
const termBox = (page: Page, name: string): Locator => group(page, name).getByRole("textbox", { name: "Add a term" });
const options = (page: Page, term: string): Locator => page.getByRole("button", { name: `Options for ${term}`, exact: true });
const saveToProtocol = (page: Page): Locator => page.getByRole("button", { name: "Save to protocol", exact: true });
const total = (page: Page): Locator => page.getByText(/^1,234 records on /);
const line = (page: Page, text: string): Locator => page.getByText(text, { exact: true });
const strategyField = (page: Page): Locator => page.getByRole("textbox", { name: "Search strategy", exact: true });

/** What the person wrote in the strategy is in no address and in no storage of the browser. */
async function expectNothingLeaked(page: Page): Promise<void> {
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]));
  for (const text of [CONCEPT, TERM, SECOND, SECOND_TERM, THIRD, THIRD_TERM, "numbat", "echidna", REVIEWER, NOTE]) {
    expect(decodeURIComponent(page.url().replaceAll("+", " ")).toLowerCase()).not.toContain(text.toLowerCase());
    expect(kept.toLowerCase()).not.toContain(text.toLowerCase());
  }
}

/** Nothing that axe finds on the page, in either theme. */
async function expectAccessible(page: Page, where: string): Promise<void> {
  for (const scheme of ["dark", "light"] as const) {
    await setTheme(page, scheme);
    expect(await violations(page, PAGE), `${where}, ${scheme}`).toEqual([]);
  }
}

/** A strategy saved through the real API, of one concept when none is given; `from` limits it to later dates. Then the page is loaded
 * again: its first read may have left before the save, and would answer that there is no strategy. */
async function saveStrategy(
  { page, token, projectId }: Seat,
  from: string | null = null,
  concepts: [name: string, terms: string[]][] = [[CONCEPT, [TERM]]],
): Promise<Strategy> {
  const response = await page.request.put(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/search-strategy`, {
    headers: authHeaders(token, createTraceId("e2e-search")),
    data: {
      row_version: null,
      document: {
        version: 1,
        mode: "blocks",
        concepts: concepts.map(([name, terms]) => ({
          id: crypto.randomUUID(),
          name,
          element: null,
          terms: terms.map((text) => ({ kind: "word", text })),
        })),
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
  const { checks, concepts } = await pubmedRoute(page);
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
  await concept.getByRole("textbox", { name: "Add a term" }).fill(TERM);
  await page.keyboard.press("Enter");
  await expect(concept.getByRole("button", { name: `Options for ${TERM}` })).toBeVisible();
  await expect(line(page, "Saved")).toBeVisible();
  await expect(total(page)).toBeVisible();
  expect(checks.at(-1)).toContain(TERM);
  await expect(line(page, "Not in the protocol yet")).toBeVisible();
  await expect(header(page, 1)).toHaveAccessibleName(/1 term 500 records alone, without the limits/);
  await expect(page.getByText(/^Without this concept/)).toHaveCount(0);

  for (const [name, term] of [[SECOND, SECOND_TERM], [THIRD, THIRD_TERM]]) {
    await page.getByRole("button", { name: "Add a concept", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Concept name" })).toBeFocused();
    await page.getByRole("textbox", { name: "Concept name" }).fill(name);
    await termBox(page, name).fill(term);
    await page.keyboard.press("Enter");
    await expect(options(page, term)).toBeVisible();
  }
  await expect(header(page, 1)).toHaveAttribute("aria-expanded", "false");
  await expect(header(page, 3)).toHaveAttribute("aria-expanded", "true");
  await expect(group(page, THIRD).getByText("Without this concept: 300 records", { exact: true })).toBeVisible();
  await expect(header(page, 2)).toHaveAccessibleName(/1 term 500 records/);
  expect(new Set(concepts.map((asked) => asked.concept_id)).size, "each concept is counted").toBe(3);

  await page.getByRole("button", { name: "Record a review", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reviewer", exact: true })).toBeFocused();
  await page.keyboard.type(REVIEWER);
  await page.getByRole("textbox", { name: "Note (optional)", exact: true }).fill(NOTE);
  await page.getByRole("region", { name: "Peer review" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Reviewed by ${REVIEWER} on `)).toBeVisible();
  await expect(line(page, "Saved")).toBeVisible();
  await expectNothingLeaked(page);
  await page.reload();
  await expect(page.getByText(`Reviewed by ${REVIEWER} on `)).toBeVisible({ timeout: 30_000 });
  await expect(line(page, NOTE)).toBeVisible();
  await expect(line(page, "Reviewed on an earlier query")).toHaveCount(0);
  await expect(header(page, 1)).toHaveAttribute("aria-expanded", "true");
  await expect(header(page, 2)).toHaveAttribute("aria-expanded", "false");
  await expect(header(page, 3)).toHaveAttribute("aria-expanded", "false");
  await expect(total(page)).toBeVisible();
  await expectAccessible(page, "three concepts and a review");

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
  await expectAccessible(page, "saved over a typed text");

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
  await expectAccessible(page, "after a run");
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
  await concept.getByRole("textbox", { name: "Add a term" }).fill("numbat tracking");
  await page.keyboard.press("Enter");
  await expect(records(page).getByText("This result is about an earlier query.")).toBeVisible();
  await expect.poll(() => titleIsMuted(page)).toBe(true);
  // Everything said of the earlier query still reads, with an abstract open too.
  await expect(line(page, "Checking PubMed")).toBeVisible();
  await row(page, 11, "random").click();
  await expectAccessible(page, "while the edited query is checked");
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
  await expectAccessible(page, "from the old link");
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
  await saveStrategy(seat, null, [[CONCEPT, [TERM]], [SECOND, [SECOND_TERM]], [THIRD, [THIRD_TERM]]]);
  const { page: viewer } = await windowOf(browser, seat.projectId, VIEWER_EMAIL, "viewer");
  const watcher = watchConsoleErrors(viewer);
  const { runs, checks, records: read, concepts } = await pubmedRoute(viewer);
  const counted: string[] = [];
  viewer.on("request", (request) => {
    if (request.url().endsWith("/term-counts")) counted.push(request.url());
  });
  await entry(viewer, /^Search/).click();
  await expect(viewer.getByRole("heading", { name: CONCEPT })).toBeVisible();
  for (const [index, [name, term]] of [[CONCEPT, TERM], [SECOND, SECOND_TERM], [THIRD, THIRD_TERM]].entries()) {
    if (index > 0) await header(viewer, index + 1).click();
    await expect(header(viewer, index + 1)).toHaveAttribute("aria-expanded", "true");
    await expect(group(viewer, name).getByText(term, { exact: true })).toBeVisible();
  }
  await expect(viewer.locator("main").getByRole("textbox")).toHaveCount(0);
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
  await expectAccessible(viewer, "a viewer");
  expect({ runs, checks, counted, read, concepts }).toEqual({ runs: [], checks: [], counted: [], read: [], concepts: [] });
  await expectNothingLeaked(viewer);
  watcher.assertNone();
});

/** How far the box of an element reaches past the window, or past the box that scrolls it: nothing is `[]`. */
const outside = (target: Locator, within: "window" | "pane"): Promise<string[]> =>
  target.evaluate((element, scope) => {
    let edge = { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
    if (scope === "pane") {
      let pane = element.parentElement;
      while (pane && !(getComputedStyle(pane).overflowY === "auto" && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement;
      if (!pane) return ["nothing scrolls it"];
      edge = pane.getBoundingClientRect();
    }
    const rect = element.getBoundingClientRect();
    const past = { top: edge.top - rect.top, left: edge.left - rect.left, bottom: rect.bottom - edge.bottom, right: rect.right - edge.right };
    return Object.entries(past)
      .filter(([, by]) => by > 0.5)
      .map(([side, by]) => `${side} by ${Math.round(by)}`);
  }, within);

/** How far an element is under the top of the box that scrolls it: 16 where `scrollIntoPane` brings it to the top. */
const belowTheTop = (target: Locator): Promise<number> =>
  target.evaluate((element) => {
    let pane = element.parentElement!;
    while (getComputedStyle(pane).overflowY !== "auto" || pane.scrollHeight <= pane.clientHeight) pane = pane.parentElement!;
    return Math.round(element.getBoundingClientRect().top - pane.getBoundingClientRect().top);
  });

/** Where a finger is taken by Close, sent to each point 1px inside and 1px outside a box of 44px at the corner of the message. */
const closeAt = (message: Locator): Promise<Record<string, boolean>> =>
  message.evaluate((element) => {
    const close = element.querySelector("[data-close-button]");
    const { left, top } = element.getBoundingClientRect();
    const hit = (x: number, y: number) => document.elementFromPoint(left + x, top + y) === close;
    return { "far corner": hit(43, 43), above: hit(30, -2), beside: hit(-2, 30) };
  });

/** The text boxes are measured by their own box: nothing grows it for a finger. */
async function expectTallBoxes(boxes: Locator[]): Promise<void> {
  for (const one of boxes) expect((await one.boundingBox())!.height, String(one)).toBeGreaterThanOrEqual(43.5);
}

test("by keyboard alone, and on a phone", async ({ page, browser }) => {
  // Two windows, each signed in on its own.
  test.setTimeout(180_000);
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search keyboard", { review_title: "Base title" });
  // Enough to pass one screen of the phone.
  const many = Array.from({ length: 24 }, (_, index) => `${TERM} ${index + 1}`);
  await saveStrategy(seat, null, [[CONCEPT, many], [SECOND, [SECOND_TERM, "echidna trench"]], [THIRD, [THIRD_TERM]]]);
  await tabTo(page, entry(page, /^Search/), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(total(page)).toBeVisible({ timeout: 30_000 });
  await expect(header(page, 1)).toHaveAttribute("aria-expanded", "true");

  await tabTo(page, header(page, 2));
  await page.keyboard.press("Enter");
  await expect(header(page, 2)).toHaveAttribute("aria-expanded", "true");
  await expect(header(page, 1)).toHaveAttribute("aria-expanded", "false");
  await tabTo(page, termBox(page, SECOND));
  await page.keyboard.type("numbat track");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Add as a phrase", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Add as nearby words", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(group(page, SECOND).getByRole("listitem").filter({ hasText: "numbat track" })).toContainText("Nearby words");
  await expect(termBox(page, SECOND)).toBeFocused();
  await expect(termBox(page, SECOND)).toHaveValue("");

  await page.keyboard.type("half");
  await tabTo(page, header(page, 3));
  await page.keyboard.press("Enter");
  await expect(header(page, 3)).toHaveAttribute("aria-expanded", "true");
  await expect(group(page, SECOND).getByText("Term not added", { exact: true })).toBeVisible();
  await expect(line(page, "Saved")).toBeVisible();

  await tabTo(page, entry(page, /^Reporting/), "Shift+Tab");
  await page.keyboard.press("Enter");
  const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await tabTo(page, ask.getByRole("button", { name: "Keep editing", exact: true }));
  await page.keyboard.press("Enter");
  await expect(ask).toHaveCount(0);
  await expect(page).toHaveURL(/protocolTab=search/);

  await tabTo(page, header(page, 2));
  await page.keyboard.press("Enter");
  await expect(termBox(page, SECOND)).toHaveValue("half");
  await expect(group(page, SECOND).getByText("Term not added", { exact: true })).toHaveCount(0);
  await tabTo(page, options(page, SECOND_TERM));
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const remove = menu.getByRole("menuitem", { name: "Remove", exact: true });
  await expect(remove).toBeVisible();
  await page.keyboard.press("End");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(options(page, SECOND_TERM)).toHaveCount(0);
  await expect(options(page, "echidna trench")).toBeFocused();
  await tabTo(page, termBox(page, SECOND));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await expect(line(page, "Saved")).toBeVisible();
  await expectAccessible(page, "by keyboard");
  await expectNothingLeaked(page);
  watcher.assertNone();

  const phone = await touchPage(browser, 390, 844);
  const phoneWatcher = watchConsoleErrors(phone);
  await pubmedRoute(phone);
  await windowOf(phone, seat.projectId);
  await phone.goto(`/projects/${seat.projectId}?tab=protocol&protocolTab=search`);
  const seeThem = phone.getByRole("button", { name: "See them", exact: true });
  const bar = phone.getByTestId("total-bar");
  await expect(bar.getByText("1,234 records", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await outside(bar, "window")).toEqual([]);
  const results = phone.getByRole("complementary", { name: "PubMed, all concepts together" });
  await expect(results.getByRole("heading", { name: "PubMed, all concepts together" })).not.toBeInViewport();
  await seeThem.tap();
  await expect(results).toBeFocused();
  await expect.poll(() => belowTheTop(results.getByRole("heading", { name: "PubMed, all concepts together" }))).toBe(16);

  await header(phone, 2).scrollIntoViewIfNeeded();
  await header(phone, 2).tap();
  await expect(header(phone, 2)).toHaveAttribute("aria-expanded", "true");
  await expect(header(phone, 1)).toHaveAttribute("aria-expanded", "false");
  expect(await outside(header(phone, 2), "pane"), "the header that was pressed").toEqual([]);

  await group(phone, SECOND).getByRole("button", { name: "Remove concept", exact: true }).tap();
  const message = phone.getByRole("listitem").filter({ hasText: `${SECOND} removed` });
  await expect(message).toBeVisible();
  await settled(phone);
  await expect.poll(() => outside(message, "window")).toEqual([]);
  expect(await outside(bar, "window")).toEqual([]);
  expect(await closeAt(message)).toEqual({ "far corner": true, above: false, beside: false });
  const [above, below] = [(await message.boundingBox())!, (await bar.boundingBox())!];
  expect(above.y + above.height, "the message stands above the bar").toBeLessThanOrEqual(below.y);
  // From far below, so that the header has to be brought back.
  await seeThem.tap();
  await expect(header(phone, 2)).not.toBeInViewport();
  await message.getByRole("button", { name: "Undo", exact: true }).tap();
  await expect(group(phone, SECOND)).toBeVisible();
  await expect(header(phone, 2)).toHaveAttribute("aria-expanded", "true");
  expect(await outside(header(phone, 2), "pane"), "the header of the concept that came back").toEqual([]);
  await expect(message).toHaveCount(0);

  await termBox(phone, SECOND).fill("numbat path");
  await phone.getByRole("button", { name: "Record a review", exact: true }).tap();
  const form = phone.getByRole("region", { name: "Peer review" });
  await expectTallBoxes([
    termBox(phone, SECOND),
    group(phone, SECOND).getByRole("textbox", { name: "Concept name" }),
    form.getByRole("textbox", { name: "Reviewer", exact: true }),
    form.getByLabel("Reviewed on", { exact: true }),
    form.getByRole("textbox", { name: "Note (optional)", exact: true }),
  ]);
  // The window becomes short.
  await termBox(phone, SECOND).tap();
  await phone.setViewportSize({ width: 390, height: 420 });
  await expect.poll(() => outside(termBox(phone, SECOND), "pane"), "the box being written in").toEqual([]);
  await phone.setViewportSize({ width: 390, height: 844 });
  // Two scrollers: this view's own, and the one of the fields, which stays mounted behind it.
  await expectFitsPhone(phone, "Search on a phone", ["main"], 2);
  await expectAccessible(phone, "on a phone");
  await expectNothingLeaked(phone);
  phoneWatcher.assertNone();
});
