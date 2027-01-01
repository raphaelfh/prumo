import { expect, test } from "@playwright/test";

import { login } from "../_fixtures/ensure-fixtures";
import { FIXTURE_PASSWORD, OWNER_EMAIL } from "../_fixtures/fixture-ids";
import { removeMade } from "../_fixtures/new-project";
import { AI_CRITERIA, projectWithKey, storeReadings, viewsOf } from "../_fixtures/screening-ai";
import {
  answers,
  answerWith,
  headline,
  openTitleList,
  openSetup,
  panelView,
  readyToAnswer,
  recordsOf,
  recordTitle,
  saveWhoDecides,
  startButton,
  storedAnswers,
  whoDecides,
  windowOf,
} from "../_fixtures/screening-title";

const NOT_READ = "The AI has not read this article. You can answer now.";

/**
 * One person, AI first, on a project of its own, run by `screening.ui.e2e.ts`, with stored readings and no
 * model: the choice with its consent, the order by match, one answer with the findings on screen, one with
 * Criteria closed and one of a record the AI has not read, and what Methods says of each.
 */
export function aiFirstTests() {
  test.describe("One person, AI first", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("records come by match with what the AI found, and Methods tells the answers apart", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI first", 3);
      await openTitleList(page, projectId);
      const setup = await openSetup(page);
      await whoDecides(page, "title and abstract", "One person, AI first");
      await expect(setup.getByText(/^The AI reads each article first\. You then read it and answer every one\./)).toBeVisible();
      await expect(setup.getByRole("checkbox", { name: "AI also reads every article" })).toHaveCount(0);
      await expect(setup.getByText(/^The AI will read 3 articles with .+, on the project's key\./)).toBeVisible();
      await saveWhoDecides(page);

      const [low, high, notRead] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [
        { assignmentId: low.assignment_id, match: 18, side: "exclude", verdicts: ["not_met", "unclear", "not_mentioned"] },
        { assignmentId: high.assignment_id, match: 71, side: "include" },
      ]);
      await openTitleList(page, projectId);
      // The list has the order in which the records are read, and tells no match before the answer.
      await expect(page.getByRole("button", { name: high.title, exact: true })).toBeVisible();
      const titles = page.locator("[data-row-open]");
      await expect(titles).toHaveText([high.title, low.title, notRead.title]);
      await expect(page.getByText("Not read by the AI, 1", { exact: true })).toBeVisible();
      await expect(page.getByText(/AI match \d/)).toHaveCount(0);

      // 1. The highest match, with what the AI found and no answer taken for it.
      await startButton(page).click();
      await expect(recordTitle(page, high.title)).toBeFocused({ timeout: 30_000 });
      const criteria = panelView(page, "Criteria");
      await expect(criteria.getByText("AI suggests: Include", { exact: true })).toBeVisible();
      await expect(criteria.getByText("AI match 71", { exact: true })).toBeVisible();
      await expect(criteria.getByRole("listitem").filter({ hasText: AI_CRITERIA.inclusion[0] })).toContainText("Met");
      await expect(answers(page).locator("[aria-pressed=true]")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Show now", exact: true })).toHaveCount(0);
      await readyToAnswer(page);
      await page.keyboard.press("Enter");
      await page.keyboard.press("r");
      await expect(recordTitle(page, high.title)).toBeFocused();
      expect(await storedAnswers(projectId)).toEqual([]);

      // 2. Criteria closed before the next record: only its place in the list came from the AI.
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      await expect(criteria).toHaveCount(0);
      await answerWith(page, "i");
      await expect(recordTitle(page, low.title)).toBeFocused();
      await answerWith(page, "i");

      // 3. The record the AI has not read, last.
      await expect(recordTitle(page, notRead.title)).toBeFocused();
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      await expect(criteria.getByText(NOT_READ)).toBeVisible();
      await answerWith(page, "e");
      await expect(headline(page)).toBeVisible();

      const marks = (await viewsOf(projectId)).map(({ assignment, what }) => `${assignment} ${what}`);
      // The two answered ones are shown their match afterwards, as in every choice with the AI.
      expect(marks.filter((mark) => !mark.endsWith(" match")).sort()).toEqual(
        [
          `${high.assignment_id} findings`,
          `${high.assignment_id} order`,
          `${high.assignment_id} suggestion`,
          `${low.assignment_id} order`,
        ].sort(),
      );
      await page.goto(`/projects/${projectId}?tab=prisma&reportingTab=methods`);
      const first = "With one person, AI first, 1 answer came";
      for (const sentence of [
        `${first} after the person saw what the AI found in the record.`,
        `${first} from the list in order of AI match, before the person saw what the AI found in the record.`,
        `${first} without any AI result of the record.`,
        "1 answer agreed with the suggestion of the AI, a Maybe counted as Include.",
      ]) {
        await expect(page.getByText(sentence)).toBeVisible({ timeout: 30_000 });
      }
      await expect(page.getByText(/went against the suggestion/)).toHaveCount(0);
    });
  });
}
