/**
 * Articles > Sources in a real browser: logged searches folded there and counted in Reporting, the old
 * addresses of the section, the article form and its list kept through Sources, and a viewer. The
 * strategy, the protocol and the logged searches are the real API; what would ask PubMed is answered by
 * the test. Every test makes its own project. The run of the protocol's query is in `search-planning`.
 *
 * Runs in `local-ui`.
 */
import { expect, test } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { VIEWER_EMAIL } from "../_fixtures/fixture-ids";
import { createProject, removeMade, uniqueName } from "../_fixtures/new-project";
import { beginScreening, savedProject, windowOf, type Seat } from "../_fixtures/protocol-final";
import { pubmedRoute } from "../_fixtures/pubmed-route";
import {
  CONCEPT,
  entry,
  expectAccessible,
  expectNothingLeaked,
  expectSources,
  line,
  saveStrategy,
  saveToProtocol,
  source,
  view,
} from "../_fixtures/search-planning";
import { adminInsert } from "../_fixtures/supabase-admin";

test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 900 } });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

/** Two searches of Embase that brought no record, logged through the real API. */
async function logTwoEmbase({ page, token, projectId }: Seat): Promise<void> {
  for (const searched_on of ["2026-01-10", "2026-02-10"]) {
    const response = await page.request.post(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/searches`, {
      headers: authHeaders(token, createTraceId("e2e-search")),
      data: { source: "embase", searched_on, reported_count: 0 },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}

test("two logged searches fold, and PRISMA counts the same", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search fold", { review_title: "Base title" });
  await logTwoEmbase(seat);
  // Counts has its table once a record is there to screen and screening has begun.
  await adminInsert("articles", [{ project_id: seat.projectId, title: "Fold record" }]);
  await beginScreening(seat);
  /** The figures of Counts, and how many searches of Embase the methods text reports. */
  const reported = async () => {
    await entry(page, /^Reporting/).click();
    const identified = page.getByRole("region", { name: "Identification", exact: true });
    await expect(identified.getByRole("row", { name: /^Records identified/ })).toBeVisible();
    const figures = await identified.getByRole("row").allInnerTexts();
    await view(page, "Methods").click();
    const text = page.getByText(/^Also searched, with no record imported/m);
    await expect(text).toBeVisible();
    return { figures, searches: (await text.innerText()).match(/Embase \(/g)?.length ?? 0 };
  };
  const toSources = async () => {
    await entry(page, /^Articles/).click();
    await view(page, "Sources").click();
    await expectSources(page);
  };
  const before = await reported();
  expect(before.searches).toBe(2);

  await toSources();
  const embase = source(page, "Embase");
  await expect(embase).toHaveCount(1);
  const fold = embase.getByRole("button", { name: "1 other run, also counted in PRISMA", exact: true });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(embase.getByText("Jan 10, 2026", { exact: true })).toHaveCount(0);
  await fold.click();
  await expect(embase.getByText("Jan 10, 2026", { exact: true })).toBeVisible();
  // Under the pointer the button has the ink of its hover, whatever its own is.
  await page.mouse.move(0, 0);
  await expectAccessible(page, "a fold open");
  expect(await reported()).toEqual(before);

  await toSources();
  await embase.getByRole("button", { name: "More actions", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Withdraw", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Withdraw this search?" }).getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(embase.getByRole("button", { name: "1 withdrawn run, no longer reported as a source", exact: true })).toBeVisible();
  await expect(fold).toHaveCount(0);
  expect(await reported()).toEqual({ figures: before.figures, searches: 1 });
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("the old links open Search and Sources", async ({ page }) => {
  // Ten loads of the page.
  test.setTimeout(240_000);
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  const seat = await savedProject(page, "search old link", { review_title: "Base title" });
  await saveStrategy(seat);
  const project = `/projects/${seat.projectId}`;
  /** Opens an old address from Overview; Back goes there, by way of `under` when a panel was opened over it, and never to the old address. */
  const follow = async (old: string, address: RegExp, arrived: () => Promise<void>, under?: RegExp) => {
    await page.goto(`${project}?tab=overview`);
    await expect(entry(page, /^Overview/)).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
    await page.goto(`${project}?${old}`);
    await arrived();
    await expect(page).toHaveURL(address);
    await expectNothingLeaked(page);
    await page.goBack();
    if (under) {
      await expect(page, old).toHaveURL(under);
      await page.goBack();
    }
    await expect(page, old).toHaveURL(/tab=overview$/);
  };
  await follow("tab=search&searchTab=strategy", /tab=protocol&protocolTab=search$/, async () => {
    await expect(page.getByRole("group", { name: CONCEPT, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(entry(page, /^Search/)).toHaveAttribute("aria-current", "page");
    await expectAccessible(page, "from the old link");
  });
  const onSources = async () => {
    await expectSources(page);
    await expect(entry(page, /^Articles/)).toHaveAttribute("aria-current", "page");
    await expect(view(page, "Sources")).toHaveAttribute("aria-selected", "true");
  };
  const list = /[?&]tab=articles&articlesTab=sources$/;
  await follow("tab=search", list, onSources);
  for (const [panel, shown] of [
    ["paste", page.getByRole("textbox", { name: "PubMed query", exact: true })],
    ["log", page.getByRole("combobox", { name: "Where the records came from" })],
    ["register", page.getByRole("region", { name: "Search ClinicalTrials.gov" })],
  ] as const) {
    await follow(`tab=search&searchPanel=${panel}`, new RegExp(`[?&]searchPanel=${panel}(&|$)`), async () => {
      await onSources();
      await expect(shown).toBeVisible();
      await expect(page).toHaveURL(/[?&]tab=articles&.*articlesTab=sources(&|$)/);
    }, list);
  }
  watcher.assertNone();
});

test("the article form and the list stay through Sources", async ({ page }) => {
  const watcher = watchConsoleErrors(page);
  await pubmedRoute(page);
  await loginViaUi(page);
  const projectId = await createProject(page, uniqueName("search form"));
  await adminInsert(
    "articles",
    Array.from({ length: 40 }, (_, index) => ({ project_id: projectId, title: `Form record ${String(index + 1).padStart(2, "0")}` })),
  );
  await page.goto(`/projects/${projectId}?tab=articles`);
  // The PDF read makes the rows taller when it ends.
  await expect(page.getByRole("row").getByText("Add PDF")).toHaveCount(40, { timeout: 30_000 });
  const search = page.getByPlaceholder(/^Search… \(/);
  await search.fill("Form");
  await page.getByRole("cell", { name: "Form record 05", exact: true }).click();
  const panel = page.getByTestId("article-side-panel");
  await panel.getByText("Form record 05", { exact: true }).click();
  await panel.getByRole("textbox", { name: "Title *" }).fill("Form record 05 revised");
  await page.keyboard.press("ControlOrMeta+Enter");
  const typed = panel.getByText("Form record 05 revised", { exact: true });
  await expect(typed).toBeVisible();
  const list = page.getByRole("table").locator("xpath=ancestor::*[contains(@class,'overflow-auto')][last()]");
  await list.evaluate((element) => element.scrollTo({ top: 200, behavior: "instant" }));

  const expectKept = async () => {
    await expect(typed).toBeVisible();
    await expect(page).toHaveURL(/articleEditor=edit/);
    await expect(search).toHaveValue("Form");
    await expect.poll(() => list.evaluate((element) => element.scrollTop), "where the list was read").toBe(200);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  };
  const toSources = async () => {
    await view(page, "Sources").click();
    await expectSources(page);
    await expect(panel).toBeHidden();
  };
  await toSources();
  await page.keyboard.press("Control+f");
  await expect(search).not.toBeFocused();
  await expectAccessible(page, "Sources over a typed form");
  await view(page, "Articles").click();
  await expectKept();

  await toSources();
  await entry(page, /^Articles/).click();
  await expectKept();
  await expectNothingLeaked(page);
  watcher.assertNone();
});

test("a viewer reads Sources", async ({ page, browser }) => {
  await pubmedRoute(page);
  const seat = await savedProject(page, "sources viewer", { review_title: "Base title" });
  await saveStrategy(seat);
  await logTwoEmbase(seat);
  await entry(page, /^Search/).click();
  await saveToProtocol(page).click();
  await expect(line(page, "Saved to the protocol.")).toBeVisible();

  const { page: viewer } = await windowOf(browser, seat.projectId, VIEWER_EMAIL, "viewer");
  const watcher = watchConsoleErrors(viewer);
  const { runs, checks } = await pubmedRoute(viewer);
  await viewer.goto(`/projects/${seat.projectId}?tab=articles&articlesTab=sources`);
  await expectSources(viewer);
  await expect(line(viewer, "You can read the searches. Only reviewers and managers can add or change one.")).toBeVisible();
  await expect(source(viewer, "PubMed")).toBeVisible();
  const fold = source(viewer, "Embase").getByRole("button", { name: "1 other run, also counted in PRISMA", exact: true });
  await fold.click();
  await expect(source(viewer, "Embase").getByRole("button", { name: "Show the query" })).toHaveCount(2);
  // What is left to press only opens what can be read.
  const writes =
    /^(More actions|Run and import|Log a search|Search ClinicalTrials\.gov|Build a search|Run the working strategy|Split and run in parts|Check it as a PubMed query)/;
  await expect(viewer.locator("main").getByRole("button", { name: writes })).toHaveCount(0);
  await expect(view(viewer, "Sources")).toBeVisible();
  await expect(viewer.locator("header").getByRole("button", { name: "Add files or log a search" })).toHaveCount(0);
  await expectAccessible(viewer, "a viewer in Sources");
  expect({ runs, checks }).toEqual({ runs: [], checks: [] });
  await expectNothingLeaked(viewer);
  watcher.assertNone();
});
