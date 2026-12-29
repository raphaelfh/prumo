import { expect, test } from "@playwright/test";

import { login } from "../_fixtures/ensure-fixtures";
import { FIXTURE_PASSWORD, OWNER_EMAIL } from "../_fixtures/fixture-ids";
import { removeMade } from "../_fixtures/new-project";
import { AI_CRITERIA, aiReadsToo, drawOf, projectWithKey, storeReadings, watchAi } from "../_fixtures/screening-ai";
import {
  answerWith,
  headline,
  openSetup,
  openTitleList,
  readyToAnswer,
  recordsOf,
  recordTitle,
  startButton,
  windowOf,
} from "../_fixtures/screening-title";
import { adminUpdate } from "../_fixtures/supabase-admin";

/**
 * The random check on a project of its own, run by `screening.ui.e2e.ts`, with stored readings and no model:
 * the start in Setup, twelve answers in the order drawn with a passed record and a pause between them, ten
 * kept, the result, the AI match back, and what Methods says. Until the end no reply holds an AI result.
 */
export function aiOnlyTests() {
  test.describe("Random check", () => {
    test.beforeEach(() => test.setTimeout(180_000));
    test.afterEach(removeMade);

    test("records come in the order drawn with the AI hidden, and ten kept give the result", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "Random check", 12);
      await aiReadsToo(token, projectId, "one_person");
      const records = await recordsOf(token, projectId, "title_abstract");
      const dropped = new Set(records.slice(0, 3).map((row) => row.assignment_id));
      await storeReadings(
        token,
        projectId,
        records.map(({ assignment_id: assignmentId }) =>
          dropped.has(assignmentId)
            ? { assignmentId, match: 12, side: "exclude", verdicts: ["not_met", "unclear", "not_mentioned"] }
            : { assignmentId, match: 71, side: "include" },
        ),
      );
      await openTitleList(page, projectId);
      const setup = await openSetup(page);
      await setup.getByText("Check the AI on random records").click();
      await expect(setup.getByText(/^You get one check of these 12 records with these criteria and this model\./)).toBeVisible();
      const ai = watchAi(page);
      await setup.getByRole("button", { name: "Start the check" }).click();
      const line = page.locator("[data-list-frame]").getByText(/^Random check:/);
      await expect(line).toHaveText("Random check: 0 of 10 kept, 0 answered.");
      await expect(setup.getByRole("radio")).toHaveCount(0);

      const draw = await drawOf(token, projectId);
      const drawn = draw.map((id) => records.find((row) => row.assignment_id === id)!);
      const titles = page.locator("[data-row-open]");
      await expect(titles).toHaveText(drawn.map((row) => row.title));

      // The first, then the third: the check waits for the second.
      await startButton(page).click();
      await expect(recordTitle(page, drawn[0].title)).toBeFocused({ timeout: 30_000 });
      await answerWith(page, "e");
      await expect(recordTitle(page, drawn[1].title)).toBeFocused();
      await openTitleList(page, projectId);
      await titles.filter({ hasText: drawn[2].title }).click();
      await expect(recordTitle(page, drawn[2].title)).toBeFocused();
      await answerWith(page, "i");
      await openTitleList(page, projectId);
      await expect(line).toHaveText("Random check: 0 of 10 kept, 1 answered. The check waits for 1 record you have not answered.");
      await page.getByRole("button", { name: "Open it", exact: true }).click();
      await expect(recordTitle(page, drawn[1].title)).toBeFocused();
      await answerWith(page, "e");
      await expect(page.getByText("Random check: 1 of 10 kept", { exact: true })).toBeVisible();

      // Other criteria pause it; the earlier ones put it back.
      const criteria = (inclusion: string[]) =>
        adminUpdate("projects", `id=eq.${projectId}`, { eligibility_criteria: { ...AI_CRITERIA, inclusion } });
      await criteria(["Adults"]);
      await openTitleList(page, projectId);
      await expect(page.getByText(/so the random check is paused\. Put the earlier ones back to go on/)).toBeVisible();
      await criteria(AI_CRITERIA.inclusion);
      await openTitleList(page, projectId);
      await expect(line).toHaveText("Random check: 1 of 10 kept, 3 answered.");

      await startButton(page).click();
      for (const { title } of drawn.slice(3)) {
        await expect(recordTitle(page, title)).toBeFocused({ timeout: 30_000 });
        await readyToAnswer(page);
        await answerWith(page, "i");
      }
      await expect(headline(page)).toBeVisible();
      await expect(page.getByText("Random check: 10 kept.", { exact: true })).toBeVisible();
      expect([ai.asked, await ai.served()], "nothing the AI found is asked or served before the end").toEqual([[], []]);

      await page.getByRole("button", { name: "See the result", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Result of the random check" })).toBeFocused();
      const missed = drawn.slice(2).filter((row) => dropped.has(row.assignment_id));
      expect(missed.length, "two of the three at most were excluded").toBeGreaterThan(0);
      await expect(
        page.getByText(new RegExp(`^You kept 10 of 12\\. The AI would have dropped ${missed.length} of them\\. With 95% confidence`)),
      ).toBeVisible();
      await expect(page.getByRole("region", { name: "Kept by you, dropped by the AI" }).getByRole("listitem")).toHaveCount(missed.length);

      await page.locator("header").getByRole("button", { name: "Back", exact: true }).click();
      await expect(headline(page)).toBeVisible();
      await page.goto(`/projects/${projectId}?tab=screening&screeningTab=title_abstract&show=all`);
      await expect.poll(() => ai.asked.length, { message: "the AI match is asked for again" }).toBeGreaterThan(0);

      await page.goto(`/projects/${projectId}?tab=prisma&reportingTab=methods`);
      await expect(page.getByText(/Random check 1 \(.+ one person answered records in an order drawn at random from 12, with the AI hidden\./)).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByText(`Of 12 answered records, 10 were kept, and the AI would have dropped ${missed.length} of these.`),
      ).toBeVisible();
    });
  });
}
