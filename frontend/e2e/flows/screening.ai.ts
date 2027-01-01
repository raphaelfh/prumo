import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { login } from "../_fixtures/ensure-fixtures";
import { FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { made, removeMade } from "../_fixtures/new-project";
import { expectFitsPhone } from "../_fixtures/phone";
import {
  AI_CRITERIA,
  AI_WORDS,
  aiReadsToo,
  projectWithKey,
  saveChoice,
  storedReadings,
  storeReadings,
  toldByServer,
  viewsOf,
  watchAi,
} from "../_fixtures/screening-ai";
import { decideByApi, pastKeyGuard } from "../_fixtures/screening-page";
import {
  answerSaved,
  answerWith,
  screeningUrl,
  idOf,
  openTitleList,
  openSetup,
  panelView,
  readyToAnswer,
  recordsOf,
  recordTitle,
  saveWhoDecides,
  startButton,
  storedAnswers,
  windowOf,
} from "../_fixtures/screening-title";
import { adminInsert } from "../_fixtures/supabase-admin";

const [LED_BY_NURSES, ADULTS] = AI_CRITERIA.inclusion;
const WHEN_BOTH = "The AI match shows when both of you have answered.";
const MARKED = "Your answer will be marked: AI seen before answering.";
const NOTHING_AGAINST = `The AI found no reason to exclude. ${ADULTS}: unclear.`;

/** Of the match, and of the findings. */
const NOTHING_TOLD = [expect.objectContaining({ state: "hidden" }), expect.objectContaining({ state: "hidden" })];

/** Criteria of the open record, docked beside it. */
const criteria = (page: Page) => panelView(page, "Criteria");
const showNow = (page: Page) => page.getByRole("button", { name: "Show now", exact: true });

async function openQueue(page: Page, projectId: string, title: string): Promise<void> {
  await openTitleList(page, projectId);
  await startButton(page).click();
  await expect(recordTitle(page, title)).toBeFocused({ timeout: 30_000 });
  await readyToAnswer(page);
}

/** Every record answered an hour ago by each of these people: a pair's last answers are held for minutes. */
const answeredBefore = (assignmentId: string, tokens: string[]) =>
  adminInsert(
    "screening_decisions",
    tokens.map((token) => ({
      id: randomUUID(),
      assignment_id: assignmentId,
      reviewer_id: idOf(token),
      decision: "include",
      created_at: new Date(Date.now() - 3_600_000).toISOString(),
    })),
  );

/**
 * The AI match on projects of their own, run by `screening.ui.e2e.ts`, with stored readings and no model:
 * the consent in Setup, the match after an answer and its Undo, Show now, To resolve and Keep with what
 * Methods says of it, two people who see nothing before both have answered, a page that is still open when
 * two people come to decide, and the AI turned off in another window. Every test removes its project.
 */
export function aiTests() {
  test.describe("AI match", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("a manager agrees in Setup; the match comes after the answer, and Undo takes it away", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI match", 3);
      await openTitleList(page, projectId);
      const setup = await openSetup(page);
      await setup.getByRole("checkbox", { name: "AI also reads every article" }).click();
      await expect(setup.getByText(/^The AI will read 3 articles with .+, on the project's key\./)).toBeVisible();
      await saveWhoDecides(page);
      await expect(setup.getByText("AI has read 0 of 3.")).toBeVisible();

      const [first, second] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [
        { assignmentId: first.assignment_id, match: 71 },
        { assignmentId: second.assignment_id, match: 34 },
      ]);
      const ai = watchAi(page);
      await openQueue(page, projectId, first.title);
      await expect(criteria(page).getByText("AI match after you answer")).toBeVisible();
      await expect(criteria(page).getByText("Not met")).toHaveCount(0);
      expect([ai.asked, await ai.served()], "nothing is asked or served before the answer").toEqual([[], []]);

      await answerWith(page, "i");
      await expect(recordTitle(page, second.title)).toBeFocused();
      await expect(page.getByText("AI match 71", { exact: true })).toBeVisible();
      expect(ai.asked.length).toBeGreaterThan(0);
      expect(ai.asked.join(), "only the answered record").not.toContain(second.assignment_id);
      const me = idOf(token);
      expect(await viewsOf(projectId)).toEqual([
        { person: me, assignment: first.assignment_id, what: "match", showNow: false },
      ]);

      await pastKeyGuard(page);
      await page.keyboard.press("u");
      await expect(recordTitle(page, first.title)).toBeFocused();
      await expect(page.getByText("AI match 71", { exact: true })).toHaveCount(0);
      expect(ai.asked.join()).not.toContain(second.assignment_id);
    });

    test("Show now shows what the AI found, and says that the answer will be marked", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI Show now", 2);
      await aiReadsToo(token, projectId, "one_person");
      const [first] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [{ assignmentId: first.assignment_id, match: 71 }]);
      const ai = watchAi(page);
      await openQueue(page, projectId, first.title);
      await expect(criteria(page).getByText("Show now marks your answer: AI seen before answering.")).toBeVisible();
      expect(ai.asked).toEqual([]);

      await showNow(page).click();
      await expect(criteria(page).getByText(MARKED)).toBeVisible();
      await expect(criteria(page).getByText("AI match 71", { exact: true })).toBeVisible();
      await expect(showNow(page)).toHaveCount(0);
      // The quote lights the same words in the record.
      await criteria(page).getByRole("button", { name: "programme led by nurses", exact: true }).click();
      await expect(page.locator("article [data-ai-quote]")).toHaveText("programme led by nurses");
      await criteria(page).getByText("AI's own words", { exact: true }).click();
      await expect(criteria(page).getByText(AI_WORDS)).toBeVisible();
      expect((await viewsOf(projectId)).map(({ what, showNow: asked }) => [what, asked])).toEqual([["findings", true]]);
      await answerWith(page, "i");
      expect(await storedAnswers(projectId)).toHaveLength(1);
    });

    test("To resolve: Keep closes an exclusion the AI found nothing against, and Methods counts it", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI To resolve", 2);
      await aiReadsToo(token, projectId, "one_person");
      const [first, second] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [
        { assignmentId: first.assignment_id, match: 71 },
        { assignmentId: second.assignment_id, match: 12, verdicts: ["not_met", "unclear", "not_mentioned"] },
      ]);
      const methods = `/projects/${projectId}?tab=prisma&reportingTab=methods`;
      await decideByApi(token, first.assignment_id, "exclude");
      // The other record waits, so no figure tells what the AI found.
      await page.goto(methods);
      await expect(page.getByText(/At title and abstract, AI \(/)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/The AI found nothing against/)).toHaveCount(0);

      await decideByApi(token, second.assignment_id, "exclude");
      await page.goto(`${screeningUrl(projectId)}&screeningTab=second_look`);
      const row = page.getByRole("button", { name: first.title, exact: true });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(NOTHING_AGAINST)).toBeVisible();
      await expect(page.getByRole("button", { name: second.title, exact: true })).toHaveCount(0);
      await row.click();
      await expect(recordTitle(page, first.title)).toBeFocused();
      await expect(criteria(page).getByRole("listitem").filter({ hasText: LED_BY_NURSES })).toContainText("Met");
      await pastKeyGuard(page);
      const saved = answerSaved(page);
      await page.getByRole("button", { name: /^Keep Exclude/ }).click();
      expect((await saved).status()).toBe(200);
      await expect(page.getByRole("heading", { name: "Nothing to resolve", exact: true })).toBeVisible();
      expect((await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(["exclude", "exclude", "exclude"]);

      await page.goto(methods);
      await expect(
        page.getByText(/The AI found nothing against 1 article that had been excluded: 1 stayed excluded when checked again\./),
      ).toBeVisible({ timeout: 30_000 });
    });

    test("two people: nothing is served to either before both have answered", async ({ browser }) => {
      const owner = await windowOf(browser, OWNER_EMAIL);
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(owner, ownerToken, "AI of two", 3);
      await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(reviewerToken), role: "reviewer" }]);
      await aiReadsToo(ownerToken, projectId, "two_people");
      const [first, second, both] = await recordsOf(ownerToken, projectId, "title_abstract");
      await storeReadings(ownerToken, projectId, [
        { assignmentId: first.assignment_id, match: 71 },
        { assignmentId: both.assignment_id, match: 34 },
      ]);

      const ofOwner = watchAi(owner);
      await openQueue(owner, projectId, first.title);
      await expect(criteria(owner).getByText(WHEN_BOTH)).toBeVisible();
      await expect(showNow(owner)).toHaveCount(0);
      await answerWith(owner, "i");
      await expect(recordTitle(owner, second.title)).toBeFocused();
      await owner.goto(`${screeningUrl(projectId)}&article=${first.article_id}`);
      await expect(criteria(owner).getByText(WHEN_BOTH)).toBeVisible({ timeout: 30_000 });
      expect(await ofOwner.served()).toEqual([]);

      // The colleague's answer comes, and for some minutes neither is told of it.
      const reviewer = await windowOf(browser, REVIEWER_B_EMAIL);
      const ofReviewer = watchAi(reviewer);
      await openQueue(reviewer, projectId, first.title);
      await expect(criteria(reviewer).getByText(WHEN_BOTH)).toBeVisible();
      await answerWith(reviewer, "i");
      await expect(recordTitle(reviewer, second.title)).toBeFocused();
      await owner.reload();
      await expect(criteria(owner).getByText(WHEN_BOTH)).toBeVisible({ timeout: 30_000 });
      // Asked past the page, the server answers the same for a record that was read and for one that was not.
      for (const token of [ownerToken, reviewerToken]) {
        const told = await toldByServer(token, projectId, first.assignment_id);
        expect(told).toEqual(NOTHING_TOLD);
        expect(told).toEqual(await toldByServer(token, projectId, second.assignment_id));
      }
      expect([await ofOwner.served(), await ofReviewer.served(), await viewsOf(projectId)]).toEqual([[], [], []]);

      await answeredBefore(both.assignment_id, [ownerToken, reviewerToken]);
      for (const page of [owner, reviewer]) {
        await page.goto(`${screeningUrl(projectId)}&article=${both.article_id}`);
        await expect(criteria(page).getByText("AI match 34", { exact: true })).toBeVisible({ timeout: 30_000 });
      }
      expect(new Set((await viewsOf(projectId)).map(({ assignment }) => assignment))).toEqual(new Set([both.assignment_id]));
    });

    test("a page still open when two people come to decide gets nothing from Show now", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI choice changed", 1);
      await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(reviewerToken), role: "reviewer" }]);
      await aiReadsToo(token, projectId, "one_person");
      const [first] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [{ assignmentId: first.assignment_id, match: 71 }]);
      const ai = watchAi(page);
      await openQueue(page, projectId, first.title);
      await expect(showNow(page)).toBeVisible();
      await saveChoice(token, projectId, "two_people");
      const refused = page.waitForResponse((r) => r.url().endsWith("/ai-findings"));
      await showNow(page).click();
      expect((await refused).status()).toBe(409);
      await expect(criteria(page).getByText(AI_WORDS)).toHaveCount(0);
      expect([await ai.served(), await viewsOf(projectId)]).toEqual([[], []]);
    });

    test("turned off in one window, the AI match leaves the other, and what was read stays", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI turned off", 2);
      await aiReadsToo(token, projectId, "one_person");
      const [first, second] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [
        { assignmentId: first.assignment_id, match: 71 },
        { assignmentId: second.assignment_id, match: 34 },
      ]);
      await decideByApi(token, first.assignment_id, "exclude");
      const other = await page.context().newPage();
      await other.goto(`${screeningUrl(projectId)}&screeningTab=second_look`);
      await expect(other.getByText(NOTHING_AGAINST)).toBeVisible({ timeout: 30_000 });

      await openTitleList(page, projectId);
      const setup = await openSetup(page);
      await setup.getByRole("checkbox", { name: "AI also reads every article" }).click();
      await saveWhoDecides(page);
      const ofPage = watchAi(page);
      const ofOther = watchAi(other);
      await other.reload();
      await expect(other.getByRole("heading", { name: "Nothing to resolve", exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(other.getByText(NOTHING_AGAINST)).toHaveCount(0);
      await page.goto(`${screeningUrl(projectId)}&article=${first.article_id}`);
      await expect(recordTitle(page, first.title)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/AI match/)).toHaveCount(0);
      expect([await ofPage.served(), await ofOther.served()]).toEqual([[], []]);
      expect(await toldByServer(token, projectId, first.assignment_id)).toEqual(NOTHING_TOLD);
      expect(await storedReadings(projectId)).toBe(2);
    });

    test("on a phone, Show now is reached by a finger in Criteria and nothing is cut", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectWithKey(page, token, "AI on a phone", 2);
      await aiReadsToo(token, projectId, "one_person");
      const [first, second] = await recordsOf(token, projectId, "title_abstract");
      await storeReadings(token, projectId, [{ assignmentId: first.assignment_id, match: 71 }]);
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        storageState: await page.context().storageState(),
      });
      made.windows.add(context);
      const phone = await context.newPage();
      await phone.goto(screeningUrl(projectId));
      await startButton(phone).tap({ timeout: 30_000 });
      await readyToAnswer(phone);
      const sheet = phone.getByRole("region", { name: "Criteria" });
      if (!(await sheet.isVisible())) await phone.getByRole("button", { name: /^Criteria/ }).tap();
      await expectFitsPhone(phone, "Criteria before Show now", ["section[aria-labelledby]"], 2);
      await sheet.getByRole("button", { name: "Show now" }).tap();
      await expect(sheet.getByText("AI match 71", { exact: true })).toBeVisible();
      await expectFitsPhone(phone, "Criteria with what the AI found", ["section[aria-labelledby]"], 2);
      await sheet.getByRole("button", { name: "Close" }).tap();
      await pastKeyGuard(phone);
      const saved = answerSaved(phone);
      await phone.getByRole("button", { name: /^Include/ }).tap();
      expect((await saved).status()).toBe(200);
      await expect(recordTitle(phone, second.title)).toBeVisible();
      await expect(phone.getByText("AI match 71", { exact: true })).toBeVisible();
      await expectFitsPhone(phone, "the next record", ["[role='group'][aria-label='Your answer']"], 2);
    });
  });
}
