import { expect, test, type Page } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { login } from "../_fixtures/ensure-fixtures";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { made, removeMade } from "../_fixtures/new-project";
import {
  answerWith,
  decidedBy,
  headline,
  idOf,
  onePersonDecides,
  openHome,
  panelView,
  projectToScreen,
  recordsOf,
  recordTitle,
  startButton,
  windowOf,
} from "../_fixtures/screening-title";
import { adminInsert, adminSelect } from "../_fixtures/supabase-admin";

const readingOrder = (page: Page) => page.getByRole("button", { name: /^Reading order/ });

/**
 * Stores a person's order as a learning would. `learned_through` lies far ahead: no answer is newer,
 * so a worker that happens to run never replaces it.
 */
async function storeOrder(projectId: string, personId: string, order: { assignment_id: string }[]): Promise<void> {
  await adminInsert("screening_orders", [
    {
      project_id: projectId,
      person_id: personId,
      assignment_ids: order.map((row) => row.assignment_id),
      learned_at: new Date().toISOString(),
      learned_through: "2099-01-01T00:00:00Z",
      learned_from: 10,
      version: 1,
    },
  ]);
}

/** The next read of the title/abstract records that is, or is not, in the person's own order. */
function recordsRead(page: Page, { isSorted }: { isSorted: boolean }) {
  return page.waitForResponse(
    async (r) =>
      /\/screening\/records\?.*title_abstract/.test(r.url()) && ((await r.json()).data.my_order_at !== null) === isSorted,
    { timeout: 30_000 },
  );
}

/** Each answer's record, in the order they were given, with the version of the sorted list that brought it (0: none). */
async function marksOf(projectId: string, personId: string) {
  const rows = await adminSelect<{ assignment_id: string; sorting_version: number | null }>(
    "screening_decisions",
    `select=assignment_id,sorting_version,screening_assignments!inner(project_id)&screening_assignments.project_id=eq.${projectId}&reviewer_id=eq.${personId}&withdraws_id=is.null&order=created_at`,
  );
  return rows.map((row) => [row.assignment_id, row.sorting_version]);
}

/** The Methods text; a new load, so that it holds what is stored now. */
async function methodsText(page: Page, projectId: string) {
  await page.goto(`/projects/${projectId}?tab=prisma&reportingTab=methods`);
  await expect(page.getByRole("heading", { name: "Methods text", exact: true })).toBeVisible({ timeout: 30_000 });
  return page.locator("main");
}

/**
 * Likely relevant first, on projects of their own, run by `screening.ui.e2e.ts`. The E2E stack in CI
 * has no worker, so nothing is learned here: each test stores the order itself, one it can tell from
 * any other. That an answer asks for a learning, and what is learned, is proved in the backend's
 * tests (`test_screening_order*.py`, `test_screening_sorting.py`). Every test removes its project.
 */
export function sortingTests() {
  test.describe("Likely relevant first", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("a new order leaves the open record, brings its first one next, can be turned off, and loses no record", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const projectId = await projectToScreen(page, "sorting", 12);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      await onePersonDecides(token, projectId);
      const queue = await recordsOf(token, projectId, "title_abstract");
      const learned = [...queue].reverse();
      await openHome(page, projectId);
      await expect(readingOrder(page)).toContainText("Random. Sorted after you keep 5 and exclude 5. So far: 0 kept, 0 excluded.");
      await startButton(page).click();
      await expect(recordTitle(page, queue[0].title)).toBeFocused({ timeout: 30_000 });

      // The read that follows the answer waits until the order is stored, however long that takes.
      let stored = () => {};
      const isStored = new Promise<void>((resolve) => (stored = resolve));
      made.routed.add(page);
      await page.route(/\/screening\/records\?/, async (route) => {
        await isStored;
        await route.continue();
      });
      const sortedRead = recordsRead(page, { isSorted: true });
      await answerWith(page, "i");
      await expect(recordTitle(page, queue[1].title)).toBeFocused();
      await storeOrder(projectId, idOf(token), learned);
      stored();
      await sortedRead;
      await expect(recordTitle(page, queue[1].title)).toBeVisible();
      await answerWith(page, "m");
      await expect(recordTitle(page, learned[0].title)).toBeFocused();
      await answerWith(page, "e");
      await expect(recordTitle(page, learned[1].title)).toBeFocused();
      expect(await marksOf(projectId, idOf(token))).toEqual([
        [queue[0].assignment_id, 0],
        [queue[1].assignment_id, 0], // on screen before the order came
        [learned[0].assignment_id, 1],
      ]);

      await openHome(page, projectId);
      await expect(headline(page)).toHaveText("9 left");
      await expect(readingOrder(page)).toContainText("Likely relevant first, learned from 10 of your answers. No record is left out.");
      await readingOrder(page).click();
      const sorting = panelView(page, "Setup").getByRole("switch", { name: "Likely relevant first" });
      await expect(sorting).toBeChecked();
      // The list follows the switch at its next read.
      const unsortedRead = recordsRead(page, { isSorted: false });
      await sorting.click();
      await unsortedRead;
      await expect(readingOrder(page)).toContainText("Random. Sorting is off.");
      // The home had the next record ready, and that one stays; the one after it is of the starting order.
      await startButton(page).click();
      await expect(recordTitle(page, learned[1].title)).toBeFocused();
      await page.keyboard.press("j");
      await expect(recordTitle(page, queue[2].title)).toBeFocused();

      await openHome(page, projectId);
      await readingOrder(page).click();
      await expect(sorting).not.toBeChecked();
      const sortedAgain = recordsRead(page, { isSorted: true });
      await sorting.click();
      await sortedAgain;
      await expect(readingOrder(page)).toContainText("Likely relevant first");
      await startButton(page).click();
      for (const { title } of [queue[2], ...learned.slice(1, -3)]) {
        await expect(recordTitle(page, title)).toBeFocused();
        await answerWith(page, "i");
      }
      await expect(headline(page)).toHaveText("12 screened.");
      await expect(readingOrder(page)).toHaveCount(0);
    });

    test("two people: each reads by their own order, and Methods gives its figures once nothing waits", async ({ browser }) => {
      const owner = await windowOf(browser, OWNER_EMAIL);
      const projectId = await projectToScreen(owner, "sorting of two", 4);
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(reviewerToken), role: "reviewer" }]);
      await decidedBy(ownerToken, projectId, "two_people");
      const [a, b, c, last] = await recordsOf(ownerToken, projectId, "title_abstract");
      const reviewer = await windowOf(browser, REVIEWER_B_EMAIL);
      const people = [
        { page: owner, token: ownerToken, order: [c, a, b, last] },
        { page: reviewer, token: reviewerToken, order: [b, c, a, last] },
      ];
      for (const { token, order } of people) await storeOrder(projectId, idOf(token), order);

      for (const { page, order } of people) {
        await openHome(page, projectId);
        await startButton(page).click();
        for (const { title } of order.slice(0, 3)) {
          await expect(recordTitle(page, title)).toBeFocused({ timeout: 30_000 });
          await answerWith(page, "i");
        }
        await expect(recordTitle(page, last.title)).toBeFocused();
      }
      for (const { token, order } of people) {
        expect(await marksOf(projectId, idOf(token))).toEqual(order.slice(0, 3).map((row) => [row.assignment_id, 1]));
      }
      for (const { page } of people) {
        const methods = await methodsText(page, projectId);
        await expect(methods).toContainText("that person's list could be sorted, likely relevant first");
        await expect(methods).not.toContainText("that a sorted list brought");
      }

      // The last answer of a pair is held for five minutes, or until each gives a later one. Both give
      // it here and take it back; then the record is chosen elsewhere, so that nothing waits.
      for (const { page } of people) {
        await openHome(page, projectId);
        await startButton(page).click();
        await expect(recordTitle(page, last.title)).toBeFocused({ timeout: 30_000 });
        await answerWith(page, "i");
        await expect(headline(page)).toBeVisible();
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(recordTitle(page, last.title)).toBeVisible();
      }
      const chosen = await fetch(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/external-selection`, {
        method: "PUT",
        headers: authHeaders(ownerToken, createTraceId("e2e-screening-external")),
        body: JSON.stringify({ article_ids: [last.article_id], source: "Another tool" }),
      });
      expect(chosen.ok, await chosen.clone().text()).toBe(true);
      for (const { page } of people) {
        await expect(await methodsText(page, projectId)).toContainText("6 of 6 answers were on records that a sorted list brought.");
      }
    });
  });
}
