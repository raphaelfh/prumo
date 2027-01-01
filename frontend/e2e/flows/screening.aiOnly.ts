import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { login } from "../_fixtures/ensure-fixtures";
import { FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { removeMade } from "../_fixtures/new-project";
import {
  AI_CRITERIA,
  aiReadsToo,
  decideAsTheWorker,
  drawOf,
  projectWithKey,
  startCheck,
  storeReadings,
  toldByServer,
  watchAi,
} from "../_fixtures/screening-ai";
import { decideByApi } from "../_fixtures/screening-page";
import {
  answerWith,
  fullTextTitle,
  headline,
  idOf,
  openSetup,
  openTitleList,
  readyToAnswer,
  recordsOf,
  recordTitle,
  screeningUrl,
  startButton,
  windowOf,
} from "../_fixtures/screening-title";
import { adminInsert, adminUpdate } from "../_fixtures/supabase-admin";

/**
 * The random check on a project of its own, run by `screening.ui.e2e.ts`, with stored readings and no model:
 * the start in Setup, twelve answers in the order drawn with a passed record and a pause between them, ten
 * kept, the result, the AI match back, and what Methods says. Until the end no reply holds an AI result.
 * Then AI only: a manager accepts a result, and what the AI decided is followed through the list, a
 * person's answer and its Undo, full text, PRISMA, Methods and the way back; and with two people, who are
 * told nothing before the end and of whom one is enough after it.
 */
const counted = (n: number, noun = "article") => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);

/** 24 records of which the AI would exclude every other one: whichever ten are drawn first, two of each are left. With a colleague two people decide. */
async function checkedProject(page: Page, token: string, label: string, colleague?: string) {
  const projectId = await projectWithKey(page, token, label, 24);
  if (colleague) await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(colleague), role: "reviewer" }]);
  await aiReadsToo(token, projectId, colleague ? "two_people" : "one_person");
  const rows = await recordsOf(token, projectId, "title_abstract");
  await storeReadings(
    token,
    projectId,
    rows.map(({ assignment_id: assignmentId }, at) =>
      at % 2 === 0
        ? { assignmentId, match: 12, side: "exclude", verdicts: ["not_met", "unclear", "not_mentioned"] }
        : { assignmentId, match: 71, side: "include" },
    ),
  );
  await startCheck(token, projectId);
  const rowOf = (id: string) => rows.find((row) => row.assignment_id === id)!;
  return { projectId, rowOf, firstTen: (await drawOf(token, projectId)).slice(0, 10) };
}

/** From the end of a check to the AI deciding, on the pages of the manager. */
async function letTheAiDecide(page: Page, projectId: string): Promise<void> {
  await openTitleList(page, projectId);
  await page.getByRole("button", { name: "See the result", exact: true }).click();
  await expect(page.getByText(/^AI only is not accepted for a review presented as systematic\./)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("checkbox", { name: "I understand that nobody will read the articles the AI excludes." }).click();
  await page.getByRole("button", { name: "Let the AI decide", exact: true }).click();
  await expect(page.getByText(/ let the AI decide on /)).toBeVisible();
}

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
      await setup.getByText("Check the AI on random articles").click();
      await expect(setup.getByText(/^You get one check of these 12 articles with these criteria and this model\./)).toBeVisible();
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
      await expect(line).toHaveText("Random check: 0 of 10 kept, 1 answered. The check waits for 1 article you have not answered.");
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

  test.describe("AI only", () => {
    test.beforeEach(() => test.setTimeout(180_000));
    test.afterEach(removeMade);

    test("a manager lets the AI decide the rest, a person overrules it, and all of it can be taken back", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const { projectId, rowOf, firstTen } = await checkedProject(page, token, "AI only");
      for (const id of firstTen) await decideByApi(token, id, "include");
      await letTheAiDecide(page, projectId);
      await expect(page.getByText(/^The AI is deciding\. \d+ articles to go\.$/)).toBeVisible();
      const { excluded, kept } = await decideAsTheWorker(projectId);
      expect(excluded.length + kept.length).toBe(14);
      await page.reload();
      await expect(
        page.getByText(
          `The AI excluded ${counted(excluded.length)} that nobody has read, kept ${counted(kept.length)} for full text and left 0 articles to you.`,
        ),
      ).toBeVisible({ timeout: 30_000 });

      // The list: what nobody has read, by its own filter.
      const list = `${screeningUrl(projectId)}&screeningTab=title_abstract&show=ai_excluded`;
      const unread = (n: number) =>
        page.getByText(n === 1 ? "The AI excluded 1 article. Nobody has read it." : `The AI excluded ${n} articles. Nobody has read them.`);
      const titles = page.locator("[data-row-open]");
      await page.goto(list);
      await expect(unread(excluded.length)).toBeVisible({ timeout: 30_000 });
      await expect(titles).toHaveCount(excluded.length);
      await expect(page.getByText("AI: Excluded", { exact: true })).toHaveCount(excluded.length);

      // One answer wins over the AI, and Undo gives the decision back.
      const { title } = rowOf(excluded[0]);
      await titles.filter({ hasText: title }).click();
      await expect(recordTitle(page, title)).toBeFocused();
      await answerWith(page, "i");
      await expect(titles).toHaveCount(excluded.length - 1);
      await expect(unread(excluded.length - 1)).toBeVisible();
      const undone = page.waitForResponse((r) => r.request().method() !== "GET" && /\/undo$/.test(r.url()));
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      expect((await undone).status()).toBe(200);
      await page.goto(list);
      await expect(unread(excluded.length)).toBeVisible({ timeout: 30_000 });
      await decideByApi(token, excluded[0], "exclude");

      // Full text says who kept the report; an answer there makes the AI's decision stay.
      const report = rowOf(kept[0]);
      await page.goto(`${screeningUrl(projectId)}&screeningTab=full_text&article=${report.article_id}`);
      await expect(fullTextTitle(page, report.title)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("Kept at title and abstract by the AI", { exact: true })).toBeVisible();
      const atFullText = await recordsOf(token, projectId, "full_text");
      await decideByApi(token, atFullText.find((row) => row.article_id === report.article_id)!.assignment_id, "include");

      await page.goto(`/projects/${projectId}?tab=prisma&reportingTab=diagram`);
      const flow = page.getByRole("img", { name: /PRISMA 2020 flow diagram/ });
      await expect(flow).toContainText("By a person: 1", { timeout: 30_000 });
      await expect(flow).toContainText(`By automation tools (AI): ${excluded.length - 1}`);
      const methods = `/projects/${projectId}?tab=prisma&reportingTab=methods`;
      await page.goto(methods);
      const text = page.getByRole("main");
      await expect(text).toContainText(`At title and abstract, the AI alone excluded ${counted(excluded.length - 1, "record")}.`, { timeout: 30_000 });
      await expect(text).toContainText(`Nobody read the ${counted(excluded.length - 1, "record")} the AI excluded.`);
      await expect(text).toContainText("prumo found no guidance that accepts a general AI model as the only screener");
      await expect(text).toContainText("A person confirmed 1 decision of the AI.");

      await openTitleList(page, projectId);
      const setup = await openSetup(page);
      await setup.getByRole("button", { name: "Take back the AI's decisions" }).click();
      const dialog = page.getByRole("dialog", { name: "Take back the AI's decisions?" });
      const returned = excluded.length + kept.length - 2;
      await expect(dialog).toContainText(`${returned} articles return to you. 1 article has a person's answer, which stays. 1 article keeps`);
      await dialog.getByRole("button", { name: "Take back the AI's decisions" }).click();
      await expect(headline(page)).toHaveText(`${returned} left`);
      await expect(page.getByText(/^The AI excluded/)).toHaveCount(0);
      await page.goto(methods);
      await expect(text).toContainText(`${returned + 1} decisions of the AI were taken back.`, { timeout: 30_000 });
      await expect(text).not.toContainText("the AI alone excluded");
    });

    test("two people are told nothing until the check ends, and then one answer is enough", async ({ browser }) => {
      const owner = await windowOf(browser, OWNER_EMAIL);
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      const { projectId, rowOf, firstTen } = await checkedProject(owner, ownerToken, "AI only of two", reviewerToken);
      // An hour ago: a pair's last answers are held for minutes.
      await adminInsert(
        "screening_decisions",
        firstTen.flatMap((assignment_id) =>
          [ownerToken, reviewerToken].map((token) => ({
            id: randomUUID(),
            assignment_id,
            reviewer_id: idOf(token),
            decision: "include",
            created_at: new Date(Date.now() - 3_600_000).toISOString(),
          })),
        ),
      );
      // Both have answered this one, which without a check would show them its match.
      const waiting = (await recordsOf(ownerToken, projectId, "title_abstract")).find((row) => !firstTen.includes(row.assignment_id))!;
      for (const token of [ownerToken, reviewerToken]) {
        const told = await toldByServer(token, projectId, firstTen[0]);
        expect(told).toEqual([expect.objectContaining({ state: "hidden" }), expect.objectContaining({ state: "hidden" })]);
        expect(told, "the same as of a record that waits").toEqual(await toldByServer(token, projectId, waiting.assignment_id));
      }

      const reviewer = await windowOf(browser, REVIEWER_B_EMAIL);
      const ofReviewer = watchAi(reviewer);
      await openTitleList(reviewer, projectId);
      await expect(reviewer.getByText("Random check: 10 kept. A manager can see the result.")).toBeVisible();
      expect([ofReviewer.asked, await ofReviewer.served()]).toEqual([[], []]);

      await letTheAiDecide(owner, projectId);
      const { excluded } = await decideAsTheWorker(projectId);
      const title = "Yoga for chronic back pain";
      await adminInsert("articles", [{ project_id: projectId, title, abstract: `${title}. Imported after the check.`, publication_year: 2025 }]);

      await openTitleList(owner, projectId);
      await expect(owner.getByText("1 article is not covered by the check.", { exact: false })).toBeVisible();
      await expect(headline(owner)).toHaveText("1 left");
      const now = async (articleId: string) =>
        (await recordsOf(reviewerToken, projectId, "title_abstract")).find((row) => row.article_id === articleId)!;
      const added = (await recordsOf(ownerToken, projectId, "title_abstract")).find((row) => row.title === title)!;
      const overruled = rowOf(excluded[0]);
      for (const row of [added, overruled]) {
        await reviewer.goto(`${screeningUrl(projectId)}&article=${row.article_id}`);
        await expect(recordTitle(reviewer, row.title)).toBeVisible({ timeout: 30_000 });
        await answerWith(reviewer, "i");
        expect((await now(row.article_id)).status, "decided by one answer").toBe("included");
      }
      await openTitleList(owner, projectId);
      await expect(headline(owner)).toHaveText("None left");
    });
  });
}
