/**
 * Reporting > Search report in a real browser: what was searched, beside the figures of Counts, copied
 * whole, and the same for a viewer. The protocol, the strategy, the searches and the report are the real
 * API; what would ask PubMed is answered by the test. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { VIEWER_EMAIL } from "../_fixtures/fixture-ids";
import { removeMade } from "../_fixtures/new-project";
import { beginScreening, savedProject, windowOf, type Seat } from "../_fixtures/protocol-final";
import { pubmedRoute } from "../_fixtures/pubmed-route";
import {
  entry,
  expectAccessible,
  expectNothingLeaked,
  expectSources,
  line,
  logTwoEmbase,
  saveStrategy,
  saveToProtocol,
  source,
  view,
} from "../_fixtures/search-planning";

const TITLE = "Tracking of small animals";
const OTHER = "We will read the lists of references.";
const FOUND = 12;

test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const report = (page: Page): Locator => page.getByRole("region", { name: "Search report", exact: true });
/** A closed or open row of the report, by the start of its name. */
const reportRow = (page: Page, name: RegExp): Locator => report(page).getByRole("button", { name });

/** The report as it reads with every row open, those inside a row too. */
async function readWhole(page: Page): Promise<string> {
  const closed = report(page).getByRole("button", { expanded: false, name: /^(?!(Copy|Copied)$)/ });
  await expect(closed).not.toHaveCount(0);
  for (let left = await closed.count(); left > 0; left = await closed.count()) await closed.first().click();
  await page.mouse.move(0, 0);
  return report(page).innerText();
}

async function openReport(page: Page): Promise<void> {
  await entry(page, /^Reporting/).click();
  await view(page, "Search report").click();
  await expect(page).toHaveURL(/reportingTab=search/);
  await expect(report(page)).toBeVisible();
}

async function copied(page: Page, as: "text" | "Markdown"): Promise<string> {
  // Else what another copy left there would pass for this one.
  await page.evaluate(() => navigator.clipboard.writeText("nothing copied"));
  await report(page).getByRole("button", { name: /^(Copy|Copied)$/ }).click();
  await page.getByRole("menuitem", { name: `Copy as ${as}`, exact: true }).click();
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(read).not.toBe("nothing copied");
  return read();
}

/** The query that the protocol holds, as the server has it. */
async function protocolQuery({ page, token, projectId }: Seat): Promise<string> {
  const response = await page.request.get(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/search-strategy/protocol`, {
    headers: authHeaders(token, createTraceId("e2e-report")),
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = (await response.json()) as { data: components["schemas"]["ProtocolQueryRead"] };
  expect(data.origin).toBe("saved");
  return data.query_text!;
}

/** A project that planned three databases, ran its PubMed query and logged two searches of Embase; opened on Sources. */
async function searchedProject(page: Page, label: string): Promise<Seat> {
  await pubmedRoute(page, { count: FOUND });
  const seat = await savedProject(page, label, {
    review_title: TITLE,
    "protocol_metadata.databases": ["PubMed", "Embase", "Scopus"],
    "protocol_metadata.other_id_methods": OTHER,
  });
  await saveStrategy(seat, "2015-01-01");
  await logTwoEmbase(seat);
  await entry(page, /^Search/).click();
  await saveToProtocol(page).click();
  await expect(line(page, "Saved to the protocol.")).toBeVisible();
  await entry(page, /^Articles/).click();
  await view(page, "Sources").click();
  await expectSources(page);
  await page.getByRole("button", { name: `Run and import ${FOUND} records`, exact: true }).click();
  await expect(source(page, "PubMed")).toContainText(`${FOUND} imported`);
  return seat;
}

test("the report says what was searched", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  const seat = await searchedProject(page, "report said");
  await beginScreening(seat);
  await entry(page, /^Reporting/).click();
  const identified = page.getByRole("region", { name: "Identification", exact: true });
  await expect(identified.getByRole("row", { name: new RegExp(`^PubMed.* ${FOUND}$`) })).toBeVisible();
  await expect(identified.getByRole("row", { name: `Records identified ${FOUND}`, exact: true })).toBeVisible();
  // Embase brought no record, so it has no row to be equal to.
  await expect(identified.getByRole("row", { name: /^Embase/ })).toHaveCount(0);

  await openReport(page);
  await expect(line(page, TITLE)).toBeVisible();
  const pubmed = reportRow(page, /^PubMed/);
  await expect(pubmed).toHaveAccessibleName(new RegExp(`^PubMed ${FOUND} identified · last searched `));
  await expect(reportRow(page, /^Embase/)).toHaveAccessibleName("Embase 0 identified · last searched Feb 10, 2026");
  await expect(line(page, `Records identified: ${FOUND}.`)).toBeVisible();
  await expectAccessible(page, "everything closed");

  const query = await protocolQuery(seat);
  expect(query).toContain("2015");
  await expect(report(page).getByText(query, { exact: true })).toHaveCount(0);
  await pubmed.click();
  await expect(pubmed).toHaveAttribute("aria-expanded", "true");
  for (const text of [`${FOUND} records identified.`, "Platform: PubMed (NCBI), searched from prumo", `Found: ${FOUND}`, `Imported: ${FOUND}`, "Run in prumo"]) {
    await expect(line(page, text)).toBeVisible();
  }
  await expect(report(page).getByText(query, { exact: true })).toBeVisible();
  await expect(report(page).getByText(/2015-01-01.*Reason: The device was new then\./)).toBeVisible();
  await reportRow(page, /^Embase/).click();
  await expect(line(page, "Last searched Feb 10, 2026 (2 searches, first Jan 10, 2026).")).toBeVisible();
  await expect(reportRow(page, /^Jan 10, 2026/)).toBeVisible();
  const planned = reportRow(page, /^Planned databases/);
  await planned.click();
  await expect(line(page, "With no search recorded: Scopus.")).toBeVisible();
  await reportRow(page, /^Other methods/).click();
  await expect(line(page, OTHER)).toBeVisible();
  await page.mouse.move(0, 0);
  await expectAccessible(page, "rows open");

  const markdown = await copied(page, "Markdown");
  expect(markdown.startsWith(`# ${TITLE}\n`)).toBe(true);
  expect(markdown).toContain(query);
  expect(markdown).toContain("Last searched Feb 10, 2026 (2 searches, first Jan 10, 2026).");
  await expectNothingLeaked(page);

  await entry(page, /^Articles/).click();
  await view(page, "Sources").click();
  await expectSources(page);
  await source(page, "Embase").getByRole("button", { name: "More actions", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Withdraw", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Withdraw this search?" }).getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(source(page, "Embase").getByRole("button", { name: "1 withdrawn run, no longer reported as a source", exact: true })).toBeVisible();
  await openReport(page);
  // The newest is the first in Sources, so the older one is what is left.
  await expect(reportRow(page, /^Embase/)).toHaveAccessibleName("Embase 0 identified · last searched Jan 10, 2026");
  expect(await copied(page, "Markdown")).not.toContain("Feb 10, 2026");
  await expectNothingLeaked(page);
  watcher.assertNone();
});

/** The report in a window of a viewer, with what the window sent to the API to change something. */
async function asViewer(browser: Browser, projectId: string) {
  const { page } = await windowOf(browser, projectId, VIEWER_EMAIL, "viewer");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const watcher = watchConsoleErrors(page);
  const { runs, checks } = await pubmedRoute(page, { count: FOUND });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(loadE2EEnv().apiUrl) && !["GET", "OPTIONS"].includes(request.method())) sent.push(`${request.method()} ${request.url()}`);
  });
  await openReport(page);
  return { page, watcher, asked: () => ({ runs, checks, sent }) };
}

test("a viewer reads the same report", async ({ page, browser }) => {
  const watcher = watchConsoleErrors(page);
  const seat = await searchedProject(page, "report viewer");
  await openReport(page);
  const text = await copied(page, "text");
  const query = await protocolQuery(seat);
  expect(text).toContain(query);
  const read = await readWhole(page);
  expect(read).toContain(query);
  expect(read).toContain("Jan 10, 2026");

  const viewer = await asViewer(browser, seat.projectId);
  expect(await copied(viewer.page, "text")).toBe(text);
  expect(await readWhole(viewer.page)).toBe(read);
  // Every button opens a row or the Copy menu.
  for (const button of await report(viewer.page).getByRole("button").all()) {
    expect(await button.getAttribute("aria-expanded"), await button.innerText()).not.toBeNull();
  }
  await expect(report(viewer.page).locator("input, textarea, select, [contenteditable='true']")).toHaveCount(0);
  await expectAccessible(viewer.page, "a viewer in the report");
  expect(viewer.asked()).toEqual({ runs: [], checks: [], sent: [] });
  await expectNothingLeaked(viewer.page);
  viewer.watcher.assertNone();
  watcher.assertNone();
});
