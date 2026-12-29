/**
 * The colour of the search planned in the protocol, in a real browser, where the computed styles are:
 * one colour for a concept, its words and its part of the query, the query copied as the server wrote
 * it, and what is left when the colours are gone. The strategy and the logged searches are the real API;
 * what would ask PubMed is answered by the test. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { setTheme } from "../_fixtures/draft-route";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { removeMade } from "../_fixtures/new-project";
import { savedProject } from "../_fixtures/protocol-final";
import { pubmedRoute, storeRun } from "../_fixtures/pubmed-route";
import {
  CONCEPT,
  entry,
  expectAccessible,
  expectNothingLeaked,
  expectSources,
  group,
  header,
  line,
  press,
  readStrategy,
  records,
  REVIEWER,
  row,
  saveStrategy,
  SECOND,
  SECOND_TERM,
  source,
  TERM,
  total,
  view,
} from "../_fixtures/search-planning";
import { adminUpdate } from "../_fixtures/supabase-admin";

test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 900 } });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const TWO: [string, string[]][] = [[CONCEPT, [TERM]], [SECOND, [SECOND_TERM]]];
const KNOWN = "40000099";

/** The query as Show the query draws it. */
const query = (page: Page): Locator => page.getByRole("complementary").getByRole("paragraph").filter({ hasText: `"${TERM}"[tiab]` });
/** The parts of a text drawn in the colour of a concept; no role tells them apart, on purpose. */
const parts = (text: Locator): Locator => text.locator("mark, span[data-n]");
const fillOf = (target: Locator): Promise<string> => target.evaluate((element) => getComputedStyle(element).backgroundColor);

/** Opens the strategy with its records and its query in sight. */
async function openResults(page: Page): Promise<void> {
  await entry(page, /^Search/).click();
  await expect(total(page)).toBeVisible({ timeout: 30_000 });
  await press(page, "Best match").click();
  await expect(row(page, 1, "best")).toBeVisible();
  await page.getByRole("button", { name: "Show the query", exact: true }).click();
  await expect(query(page)).toBeVisible();
}

test("one colour links a concept, its words and its query", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  let missedBy: string[] = [];
  await pubmedRoute(page, {
    known: () => [{ kind: "pmid", value: KNOWN, pmid: KNOWN, status: "missed", missed_by: missedBy, missed_by_limits: false }],
  });
  const seat = await savedProject(page, "search colour", { review_title: "Base title" });
  const { document } = await saveStrategy(seat, null, TWO);
  await openResults(page);

  const marks = parts(row(page, 1, "best"));
  await expect(marks).toHaveText([TERM, TERM, SECOND_TERM]);
  // The number of a concept stands at its first mark in a title.
  expect(await marks.evaluateAll((all) => all.map((mark) => mark.getAttribute("data-n")))).toEqual(["1", null, "2"]);
  await expect(parts(row(page, 2, "best"))).toHaveCount(0);
  await expect(row(page, 5, "best")).toContainText("<i>Vombatus</i> & a wombat tunnel");
  await expect(parts(row(page, 5, "best"))).toHaveText([SECOND_TERM]);
  await expect(parts(query(page))).toHaveText([`("${TERM}"[tiab])`, `("${SECOND_TERM}"[tiab])`]);
  expect(await parts(query(page)).evaluateAll((all) => all.map((part) => part.getAttribute("data-n")))).toEqual(["1", "2"]);

  const [first, second] = [await fillOf(header(page, 1)), await fillOf(header(page, 2))];
  const page0 = await fillOf(page.locator("body"));
  expect(new Set([first, second, page0, "rgba(0, 0, 0, 0)"]).size, "two colours, and neither is the page's").toBe(4);
  /** The words and the parts of the query have the fills of the headers. */
  const expectLinked = async () => {
    await expect.poll(async () => [await fillOf(header(page, 1)), await fillOf(header(page, 2))]).toEqual([first, second]);
    await expect.poll(() => marks.evaluateAll((all) => all.map((mark) => getComputedStyle(mark).backgroundColor))).toEqual([first, first, second]);
    await expect
      .poll(() => parts(query(page)).evaluateAll((all) => all.map((part) => getComputedStyle(part).backgroundColor)))
      .toEqual([first, second]);
  };
  await expectLinked();
  // The name is read before the figures beside it.
  const weight = (text: string) => header(page, 1).getByText(text, { exact: true }).evaluate((element) => Number(getComputedStyle(element).fontWeight));
  expect(await weight("1 term")).toBeLessThan(await weight(CONCEPT));

  await page.getByRole("textbox", { name: "Add a PMID or DOI" }).fill(KNOWN);
  await page.keyboard.press("Enter");
  await expect(line(page, "Saved")).toBeVisible();
  if (document.mode !== "blocks") throw new Error("the strategy has concepts");
  missedBy = [document.concepts[1].id];
  await page.getByRole("button", { name: "Check these articles", exact: true }).click();
  const missed = page.getByRole("listitem").filter({ hasText: KNOWN });
  await expect(missed).toContainText(`Missed by 2${SECOND}`);
  expect(await fillOf(missed.getByText("2", { exact: true })), "missed by").toBe(second);

  await group(page, CONCEPT).getByRole("button", { name: "Remove concept", exact: true }).click();
  await expect(header(page, 1)).toHaveAccessibleName(new RegExp(SECOND));
  await expect(header(page, 2)).toHaveCount(0);
  // It is the first now, in the colour it had.
  await expect.poll(() => fillOf(header(page, 1))).toBe(second);
  await page.getByRole("listitem").filter({ hasText: `${CONCEPT} removed` }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(header(page, 2)).toHaveAccessibleName(new RegExp(SECOND));
  await expect(line(page, "Saved")).toBeVisible();
  await expectLinked();
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("the query is copied as the server wrote it", async ({ page, context }) => {
  const watcher = watchConsoleErrors(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  let missedBy: string[] = [];
  await pubmedRoute(page, {
    known: () => [{ kind: "pmid", value: KNOWN, pmid: KNOWN, status: "missed", missed_by: missedBy, missed_by_limits: false }],
  });
  const seat = await savedProject(page, "search copy", { review_title: "Base title" });
  // With a limit, so that a part of the query is of no concept.
  const { document } = await saveStrategy(seat, "2015-01-01", TWO);
  if (document.mode !== "blocks") throw new Error("the strategy has concepts");
  missedBy = document.concepts.map(({ id }) => id);
  await openResults(page);
  await expect(parts(query(page))).toHaveCount(2);
  await query(page).evaluate((element) => getSelection()!.selectAllChildren(element));
  await page.keyboard.press("ControlOrMeta+c");
  const { query_text } = await readStrategy(seat);
  expect(query_text).toContain("2015");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(query_text);

  await page.getByRole("textbox", { name: "Add a PMID or DOI" }).fill(KNOWN);
  await page.keyboard.press("Enter");
  await expect(line(page, "Saved")).toBeVisible();
  await page.getByRole("button", { name: "Check these articles", exact: true }).click();
  const missed = page.getByText(/^Missed by/);
  await missed.evaluate((element) => getSelection()!.selectAllChildren(element));
  await page.keyboard.press("ControlOrMeta+c");
  // One line, without the numbers, as the titles are.
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`Missed by ${CONCEPT}, ${SECOND}`);
  await expectNothingLeaked(page);
  watcher.assertNone();
});

/** What of a part is not colour: its number after it, and its underline. */
const drawn = (part: Locator) =>
  part.evaluate((element) => {
    const after = getComputedStyle(element, "::after");
    const { borderBottomWidth, borderBottomStyle } = getComputedStyle(element);
    return { number: after.content.replace(/ \/ ""$/, ""), line: `${borderBottomWidth} ${borderBottomStyle}` };
  });

test("colour is not the only sign", async ({ page }, testInfo) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search signs", {
    review_title: "Base title",
    "protocol_metadata.databases": ["Embase", "Scopus", "CENTRAL"],
  });
  for (const name of ["embase", "scopus"]) {
    const logged = await page.request.post(`${loadE2EEnv().apiUrl}/api/v1/projects/${seat.projectId}/searches`, {
      headers: authHeaders(seat.token, createTraceId("e2e-search")),
      data: { source: name, searched_on: "2026-01-10", reported_count: 0 },
    });
    expect(logged.ok(), await logged.text()).toBe(true);
  }
  // Its file never came.
  await adminUpdate("search_runs", `project_id=eq.${seat.projectId}&source=eq.scopus`, { reported_count: 5 });
  const { query_text, row_version } = await saveStrategy(seat, null, TWO);
  await storeRun(seat, { query_text, strategy_version: row_version }, 3);

  await page.emulateMedia({ forcedColors: "active" });
  await openResults(page);
  await expect(header(page, 2).getByText("2", { exact: true })).toBeVisible();
  await expect(header(page, 2).getByText(SECOND, { exact: true })).toBeVisible();
  expect(await drawn(parts(row(page, 1, "best")).first())).toEqual({ number: '"1"', line: "2px solid" });
  expect(await drawn(parts(row(page, 1, "best")).nth(1)), "a later mark has no number").toEqual({ number: "none", line: "2px solid" });
  expect(await drawn(parts(query(page)).nth(1))).toEqual({ number: '"2"', line: "2px solid" });
  const chosen = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.background = "Highlight";
    const { backgroundColor } = getComputedStyle(probe);
    probe.remove();
    return backgroundColor;
  });
  expect(await fillOf(press(page, "Best match")), "the order that is pressed").toBe(chosen);
  expect(await fillOf(press(page, "Random 10"))).not.toBe(chosen);
  expect(await fillOf(parts(row(page, 1, "best")).first()), "a mark has the page's own fill").toBe(await fillOf(page.locator("body")));
  const numberInk = (part: Locator) => part.evaluate((element) => getComputedStyle(element, "::after").color);
  expect(await numberInk(parts(row(page, 1, "best")).first()), "its number has the ink of the page").toBe(await numberInk(parts(query(page)).first()));
  await expect(page.getByRole("button", { name: "Save to protocol", exact: true })).toHaveCSS("border-top-width", "1px");
  await page.screenshot({ path: testInfo.outputPath("forced-colours-search.png") });

  await entry(page, /^Articles/).click();
  await view(page, "Sources").click();
  await expectSources(page);
  for (const [name, words] of [["PubMed", "3 imported"], ["CENTRAL", "Planned · needs its own query"], ["Embase", "0 results"], ["Scopus", "0 of 5 imported"]]) {
    const state = source(page, name).getByRole("paragraph").filter({ hasText: words });
    await expect(state, name).toBeVisible();
    await expect(state.locator("svg"), name).toBeVisible();
  }
  await page.screenshot({ path: testInfo.outputPath("forced-colours-sources.png") });

  /** Where the pill of a source starts. */
  const pillAt = async (name: string) => (await source(page, name).getByRole("paragraph").filter({ has: page.locator("svg") }).first().boundingBox())!.x;
  await page.setViewportSize({ width: 768, height: 900 });
  const [first, ...rest] = await Promise.all(["PubMed", "CENTRAL", "Embase", "Scopus"].map(pillAt));
  expect(rest, "the states are one column").toEqual([first, first, first]);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.emulateMedia({ forcedColors: "none" });
  await expectAccessible(page, "the states of Sources");
  await openResults(page);
  await row(page, 1, "best").click();
  await expectAccessible(page, "marks, key and query");
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("a print from the dark theme is whole, and has the colours of the light one", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search paper", { review_title: "Base title" });
  await saveStrategy(seat, null, TWO);
  await openResults(page);
  // A review is noted, and its row and the block are folded: paper shows it all the same.
  const fold = (name: string) => page.getByRole("button", { name, exact: true });
  await fold("Notes for your report").click();
  await fold("Peer review of the query").click();
  await fold("Record a review").click();
  await page.getByRole("textbox", { name: "Reviewer", exact: true }).fill(REVIEWER);
  await fold("Save").click();
  await fold("Peer review of the query").click();
  await fold("Notes for your report").click();
  const review = page.getByText(`Reviewed by ${REVIEWER} on `);
  await expect(review).toBeHidden();
  const inkOf = (target: Locator) => target.evaluate((element) => getComputedStyle(element).color);
  const texts = [header(page, 1).getByText(CONCEPT, { exact: true }), records(page).getByText("Journal of Test Animals · 2024").first()];
  const inks = () => Promise.all(texts.map(inkOf));
  await setTheme(page, "light");
  const light = await inks();
  await setTheme(page, "dark");
  expect(await inks()).not.toEqual(light);
  await page.emulateMedia({ media: "print" });
  expect(await inks()).toEqual(light);
  await expect(review).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Reference" })).toBeHidden();

  // A page of A4. What does not fit goes on: nothing is left in a box that scrolls.
  await page.setViewportSize({ width: 794, height: 1123 });
  const last = await row(page, 10, "best").boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.scrollHeight));
  await expect(page.getByTestId("total-bar")).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(entry(page, /^Search/)).toBeHidden();
  const sheets = (await page.pdf({ format: "A4" })).toString("latin1").match(/\/Type\s*\/Page\b/g);
  expect(sheets!.length).toBeGreaterThan(1);
  await expectNothingLeaked(page);
  watcher.assertNone();
});
