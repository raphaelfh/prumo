import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { ensurePdfObject, pdfBytes } from "../_fixtures/article-pdf";
import { loginViaUiAs } from "../_fixtures/auth";
import { login } from "../_fixtures/ensure-fixtures";
import {
  FIXTURE_PASSWORD,
  OWNER_EMAIL,
  OWNER_NAME,
  REVIEWER_B_EMAIL,
  REVIEWER_B_NAME,
} from "../_fixtures/fixture-ids";
import { made, removeMade } from "../_fixtures/new-project";
import { expectFitsPhone, touchPage } from "../_fixtures/phone";
import { apiGet, decideByApi, pastKeyGuard } from "../_fixtures/screening-page";
import {
  addPdfInDialog,
  ANSWER_ROUTE,
  answers,
  answerSaved,
  countAnswers,
  decidedBy,
  fullTextTitle,
  headline,
  homeUrl,
  panelView,
  projectToScreen,
  recordsOf,
  recordTitle,
  storedAnswers,
} from "../_fixtures/screening-title";
import { settled } from "../_fixtures/settled";
import { adminInsert, adminSelect } from "../_fixtures/supabase-admin";

/** One object for the PDFs of every project made here, so that none is left behind with it. */
const PDF_KEY = "e2e-fixtures/full-text.pdf";
const fullTextUrl = (projectId: string) => `${homeUrl(projectId)}&screeningTab=full_text`;
const secondLookUrl = (projectId: string) => `${homeUrl(projectId)}&screeningTab=second_look`;

const pdf = (page: Page): Locator => page.locator("[data-pdf-viewer-body]");
/** The seven usual reasons: these projects have no protocol. */
const question = (page: Page): Locator => page.getByRole("group", { name: "What is the main reason?" });
const button = (page: Page, name: string | RegExp): Locator => page.getByRole("button", { name, exact: true });

async function windowOf(browser: Browser, email: string, width = 1440, height = 900): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height } });
  made.windows.add(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await loginViaUiAs(page, email, FIXTURE_PASSWORD);
  return page;
}

interface ProjectOptions {
  /** How many come to full text. */
  records: number;
  /** How many of them, from the first of the queue on, have a PDF of three pages. */
  pdfs: number;
  /** Records that stay at title/abstract, without an answer. */
  unread?: number;
}

const idOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub as string;

async function addPdfs(projectId: string, articleIds: string[]): Promise<void> {
  if (articleIds.length === 0) return;
  await ensurePdfObject(PDF_KEY, pdfBytes({ pages: 3, width: 612, height: 792 }));
  await adminInsert(
    "article_files",
    articleIds.map((article_id) => ({
      project_id: projectId,
      article_id,
      file_type: "pdf",
      file_role: "MAIN",
      storage_key: PDF_KEY,
      original_filename: "Smith-2022-external-validation-of-a-risk-model.pdf",
    })),
  );
}

/** A project of its own, without a protocol, that one person screens; what comes to full text was included by API. */
async function onePersonAtFullText(page: Page, label: string, { records, pdfs, unread = 0 }: ProjectOptions) {
  const projectId = await projectToScreen(page, label, records + unread);
  const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  await decidedBy(token, projectId, "one_person");
  for (const row of (await recordsOf(token, projectId, "title_abstract")).slice(0, records)) {
    await decideByApi(token, row.assignment_id, "include");
  }
  const queue = await recordsOf(token, projectId, "full_text");
  expect(queue).toHaveLength(records);
  await addPdfs(projectId, queue.slice(0, pdfs).map((row) => row.article_id));
  return { projectId, token, queue };
}

/** From the full-text home into its queue. */
async function startReading(page: Page, projectId: string, first: string): Promise<void> {
  await page.goto(fullTextUrl(projectId));
  await button(page, /^(Start screening|Continue)/).click({ timeout: 30_000 });
  await expect(fullTextTitle(page, first)).toBeFocused({ timeout: 30_000 });
}

/** One key that stores an answer, once the record or the question has been there long enough. */
async function storeWith(page: Page, key: string): Promise<void> {
  await pastKeyGuard(page);
  const saved = answerSaved(page);
  await page.keyboard.press(key);
  expect((await saved).status()).toBe(200);
}

/** `E`, then the reason's digit. */
async function excludeWith(page: Page, digit: string): Promise<void> {
  await pastKeyGuard(page);
  await page.keyboard.press("e");
  await expect(question(page)).toBeVisible();
  await storeWith(page, digit);
}

const reasonsStored = async (projectId: string) =>
  (await storedAnswers(projectId, "full_text")).map(({ decision, exclusion_reason }) => exclusion_reason ?? decision);

/**
 * Full text on projects of their own, run by `screening.ui.e2e.ts`: the reason by key, changed later
 * by mouse, key and touch; a record without a PDF; reading by key and the room the PDF has, with its bar whole; two people
 * who chose different reasons; and an answer in each phase at once. Every test removes its project.
 * No worker reads the PDFs, so each stays "waiting to be read", which the screen does not say.
 */
export function fullTextTests() {
  test.describe("Full text", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("without a protocol: E, then 4, stores the usual reason, and PRISMA counts it", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const { projectId, queue } = await onePersonAtFullText(page, "reason by key", { records: 2, pdfs: 2 });
      const sent = countAnswers(page);
      await startReading(page, projectId, queue[0].title);
      await expect(pdf(page).locator("canvas").first()).toBeVisible({ timeout: 30_000 });
      await pastKeyGuard(page);
      // A digit outside the question and Enter in it pick nothing.
      await page.keyboard.press("4");
      await page.keyboard.press("e");
      await expect(question(page).getByRole("button")).toHaveCount(7);
      await pastKeyGuard(page);
      await page.keyboard.press("Enter");
      await expect(question(page)).toBeVisible();
      expect(sent()).toBe(0);
      await storeWith(page, "4");
      await expect(fullTextTitle(page, queue[1].title)).toBeFocused();
      await expect(page.getByText("You: Exclude, Wrong outcome.")).toBeVisible();
      expect(await reasonsStored(projectId)).toEqual(["Wrong outcome"]);

      // PRISMA gives the reports' figures once none of them waits.
      await storeWith(page, "i");
      await page.goto(`/projects/${projectId}?tab=prisma`);
      await expect(page.getByRole("row", { name: "Reports excluded 1", exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("row", { name: "Wrong outcome 1", exact: true })).toBeVisible();
    });

    test("the reason is changed three times: by mouse, by key and by touch", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const { projectId, token, queue } = await onePersonAtFullText(page, "reason changed", { records: 1, pdfs: 1 });
      const [{ title, article_id: article, assignment_id: assignment }] = queue;
      await decideByApi(token, assignment, "exclude", "Wrong population");
      const recordUrl = `${fullTextUrl(projectId)}&article=${article}`;

      await page.goto(recordUrl);
      await expect(page.getByText("Your answer: Exclude, Wrong population")).toBeVisible({ timeout: 30_000 });
      await pastKeyGuard(page);
      await button(page, "Change reason").click();
      await expect(question(page).getByRole("button", { name: /Wrong population/ })).toContainText("Current reason");
      await pastKeyGuard(page);
      let saved = answerSaved(page);
      await question(page).getByRole("button", { name: /Wrong comparator/ }).click();
      expect((await saved).status()).toBe(200);
      await expect(headline(page)).toBeVisible(); // back where the address came from

      await page.goto(recordUrl);
      await expect(page.getByText("Your answer: Exclude, Wrong comparator")).toBeVisible({ timeout: 30_000 });
      await excludeWith(page, "4");
      await expect(headline(page)).toBeVisible();

      const phone = await touchPage(browser, 390, 844);
      await loginViaUiAs(phone, OWNER_EMAIL, FIXTURE_PASSWORD);
      await phone.goto(recordUrl);
      await expect(phone.getByText("Your answer: Exclude, Wrong outcome")).toBeVisible({ timeout: 30_000 });
      await expectFitsPhone(phone, "Look again", ["main", "header"]);
      await pastKeyGuard(phone);
      await button(phone, "Change reason").tap();
      const design = question(phone).getByRole("button", { name: /Wrong study design/ });
      await expect(design).toBeVisible();
      await expectFitsPhone(phone, "the question", ["main", "header"]);
      await pastKeyGuard(phone);
      saved = answerSaved(phone);
      await design.tap();
      expect((await saved).status()).toBe(200);

      expect(await reasonsStored(projectId)).toEqual([
        "Wrong population",
        "Wrong comparator",
        "Wrong outcome",
        "Wrong study design",
      ]);
      const [row] = (
        await apiGet<{ rows: Array<{ title: string; outcome_exclusion_reason: string }> }>(
          `/projects/${projectId}/screening/records?phase=full_text`,
          token,
        )
      ).rows;
      expect(row).toMatchObject({ title, outcome_exclusion_reason: "Wrong study design" });
    });

    test("no PDF: E stores nothing, Skip comes back, N, then a PDF added later changes no answer", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const { projectId, queue } = await onePersonAtFullText(page, "no pdf", { records: 2, pdfs: 0 });
      const [first, second] = queue.map((row) => row.title);
      const sent = countAnswers(page);
      await startReading(page, projectId, first);
      await expect(page.getByText("There is no PDF for this record yet.")).toBeVisible();
      await expect(answers(page).getByRole("button")).toHaveText([/^Add PDF/, /^Not retrieved/]);
      await pastKeyGuard(page);
      for (const key of ["e", "4", "i"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(300);
      }
      await expect(question(page)).toHaveCount(0);
      await page.keyboard.press("j");
      await expect(fullTextTitle(page, second)).toBeFocused();
      await button(page, "Skip").click();
      await expect(fullTextTitle(page, first)).toBeFocused(); // the end: the first one skipped is back
      expect(sent()).toBe(0);
      await storeWith(page, "n");
      await expect(fullTextTitle(page, second)).toBeFocused();
      await expect(button(page, "Skip")).toHaveCount(0); // the only one left

      await page.goto(fullTextUrl(projectId));
      await button(page, "Missing PDFs (2)").click({ timeout: 30_000 });
      await expect(page).toHaveURL(/[?&]pdf=missing\b/);
      await button(page, first).click();
      await expect(page.getByText("Your answer: Not retrieved")).toBeVisible();
      await button(page, "Add PDF").click();
      await addPdfInDialog(page, "report.pdf");
      await expect(fullTextTitle(page, first)).toBeFocused();
      await expect(page.getByText(/The outcome stays Not retrieved/)).toBeVisible();
      await expect(pdf(page)).toBeVisible();
      expect(await reasonsStored(projectId)).toEqual(["not_retrieved"]);

      await storeWith(page, "i");
      await expect(button(page, "Missing PDFs (1)")).toBeVisible(); // back in the filtered list
      expect(await reasonsStored(projectId)).toEqual(["not_retrieved", "include"]);
    });

    for (const { width, height, least, touch } of [
      { width: 1280, height: 720, least: 0.6, touch: false },
      { width: 390, height: 844, least: 0.55, touch: true },
    ]) {
      test(`the PDF is read and answered by key, and has its room at ${width}x${height}`, async ({ browser }) => {
        const page = touch ? await touchPage(browser, width, height) : await windowOf(browser, OWNER_EMAIL, width, height);
        if (touch) await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
        const { projectId, queue } = await onePersonAtFullText(page, "reading by key", { records: 3, pdfs: 3 });
        await startReading(page, projectId, queue[0].title);
        const scrolled = () => pdf(page).evaluate((element) => element.scrollTop);
        for (const [at, { title }] of queue.slice(0, 2).entries()) {
          await expect(fullTextTitle(page, title)).toBeFocused();
          await expect(pdf(page).locator("canvas").first()).toBeVisible({ timeout: 30_000 });
          expect(await scrolled(), `record ${at + 1} opens at its top`).toBe(0);
          await page.keyboard.press("PageDown");
          await expect.poll(scrolled).toBeGreaterThan(100);
          if (at === 0) await storeWith(page, "i");
        }
        // The line of the bar holds the last record now: that costs no height.
        await expect(page.getByText("You: Include.")).toBeVisible();
        await expect(panelView(page, "Criteria")).toHaveCount(touch ? 0 : 1);
        await settled(page);
        const share = await pdf(page).evaluate((element) => element.getBoundingClientRect().height / window.innerHeight);
        expect(share, "the PDF's part of the window").toBeGreaterThanOrEqual(least);
      });
    }

    test("the bar of the PDF cuts nothing beside an open panel or on a phone", async ({ browser }) => {
      const page = await touchPage(browser, 820, 1180);
      await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
      const { projectId, queue } = await onePersonAtFullText(page, "bar of the pdf", { records: 1, pdfs: 1 });
      await startReading(page, projectId, queue[0].title);
      await expect(pdf(page).locator("canvas").first()).toBeVisible({ timeout: 30_000 });
      const toggle = page.getByTestId("pinned-toggle-right").getByRole("button");
      if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
      await expect(panelView(page, "Criteria")).toBeVisible();
      for (const width of [820, 390, 320]) {
        if (width === 390) await toggle.click();
        if (width < 820) await page.setViewportSize({ width, height: 844 });
        await settled(page);
        const faults = await page.getByRole("combobox", { name: "Select document" }).evaluate((file) => {
          const bar = file.closest(".grid")!;
          const cut = [...bar.querySelectorAll("button, input")].flatMap((control) => {
            const box = control.getBoundingClientRect();
            if (box.width === 0) return [];
            for (let around = control.parentElement!; around !== bar.parentElement; around = around.parentElement!) {
              const outer = around.getBoundingClientRect();
              if (box.left < outer.left - 0.5 || box.right > outer.right + 0.5) return [control.getAttribute("aria-label") ?? control.tagName];
            }
            return [];
          });
          if (file.querySelector("svg")!.getBoundingClientRect().width < 14) cut.push("the arrow of the document");
          // Its parts are as high as the buttons beside them, and an iPhone does not zoom to the page box.
          const page = bar.querySelector("input")!;
          for (const part of [file, page]) if (part.getBoundingClientRect().height > 36) cut.push(`${part.getAttribute("aria-label")} fills the bar`);
          if (parseFloat(getComputedStyle(page).fontSize) < 16) cut.push("the page box is under 16px");
          // Its touch area reaches past what is painted, as long as nothing around it cuts it off.
          const { left, top, width, height } = file.getBoundingClientRect();
          const hit = document.elementFromPoint(left + width / 2, top + height / 2 - 19);
          return hit && file.contains(hit) ? cut : [...cut, "the touch area of the document"];
        });
        expect(faults, `window of ${width}`).toEqual([]);
      }
    });

    test("two people, different reasons: blind until both answered; one settles, the other is asked to look again", async ({ browser }) => {
      const owner = await windowOf(browser, OWNER_EMAIL);
      // The last answer of a pair is held until each of them gave a later one: a record more in each phase.
      const projectId = await projectToScreen(owner, "different reasons", 3);
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(reviewerToken), role: "reviewer" }]);
      await decidedBy(ownerToken, projectId, "two_people");
      for (const row of await recordsOf(ownerToken, projectId, "title_abstract")) {
        await decideByApi(ownerToken, row.assignment_id, "include");
        await decideByApi(reviewerToken, row.assignment_id, "include");
      }
      const queue = await recordsOf(ownerToken, projectId, "full_text");
      expect(queue).toHaveLength(2);
      await addPdfs(projectId, queue.map((row) => row.article_id));
      const [first, second] = queue;

      await startReading(owner, projectId, first.title);
      await excludeWith(owner, "3");
      await expect(fullTextTitle(owner, second.title)).toBeFocused();

      const reviewer = await windowOf(browser, REVIEWER_B_EMAIL);
      await startReading(reviewer, projectId, first.title);
      await expect(reviewer.getByText(OWNER_NAME)).toHaveCount(0);
      await excludeWith(reviewer, "4");
      await expect(fullTextTitle(reviewer, second.title)).toBeFocused();
      // Both answered; the last answer is still held, and nothing of the other's is told to either.
      for (const token of [ownerToken, reviewerToken]) {
        const read = await apiGet<{ peer_decisions: unknown[]; status: string }>(
          `/screening/assignments/${first.assignment_id}`,
          token,
        );
        expect(read).toMatchObject({ peer_decisions: [], status: "awaiting_others" });
      }
      await excludeWith(owner, "1");
      await excludeWith(reviewer, "1");
      await expect(headline(reviewer)).toBeVisible();

      const [ownerLook, reviewerLook] = [
        [owner, REVIEWER_B_NAME],
        [reviewer, OWNER_NAME],
      ] as const;
      for (const [page, other] of [ownerLook, reviewerLook]) {
        await page.goto(secondLookUrl(projectId));
        await expect(page.getByText(`You and ${other} chose different reasons`)).toBeVisible({ timeout: 30_000 });
        await button(page, first.title).click();
        await expect(fullTextTitle(page, first.title)).toBeFocused();
        await expect(page.getByText(`You and ${other} chose different reasons`)).toBeVisible();
        await pastKeyGuard(page);
        await page.keyboard.press("e");
        await expect(question(page).getByRole("button", { name: /Wrong comparator/ })).toContainText(page === owner ? "You" : other);
        await expect(question(page).getByRole("button", { name: /Wrong outcome/ })).toContainText(page === owner ? other : "You");
      }

      // The owner settles while the reviewer has the question open on what was true before.
      const isRuling = (page: Page) => page.waitForResponse((r) => r.request().method() === "POST" && /\/arbitration$/.test(r.url()));
      await pastKeyGuard(owner);
      const ruled = isRuling(owner);
      await owner.keyboard.press("4");
      expect((await ruled).status()).toBe(200);
      await expect(owner.getByText("Nothing needs a second look.")).toBeVisible();

      const refused = isRuling(reviewer);
      await reviewer.keyboard.press("3");
      expect((await refused).status()).toBe(409);
      await expect(reviewer.getByText("Not saved.", { exact: true })).toBeVisible();
      await expect(
        reviewer.getByText("A colleague settled this record as Exclude, Wrong outcome, meanwhile.", { exact: true }),
      ).toBeVisible();
      await expect(fullTextTitle(reviewer, first.title)).toBeVisible();
      expect(
        await adminSelect("screening_arbitrations", `select=exclusion_reason&assignment_id=eq.${first.assignment_id}`),
      ).toEqual([{ exclusion_reason: "Wrong outcome" }]);
    });

    test("an answer in each phase at once: both are stored, and each Undo takes back its own", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const { projectId, token, queue } = await onePersonAtFullText(page, "both phases", { records: 2, pdfs: 2, unread: 2 });
      const [abstract, nextAbstract] = (await recordsOf(token, projectId, "title_abstract")).filter((row) => row.status === "to_screen");
      // The title/abstract answer waits on its way until the full-text one is stored.
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      await page.route(ANSWER_ROUTE, async (route) => {
        if (route.request().url().includes(abstract.assignment_id)) await released;
        await route.continue();
      });
      made.routed.add(page);

      await page.goto(`${homeUrl(projectId)}&screeningTab=title_abstract&read=1`);
      await expect(recordTitle(page, abstract.title)).toBeFocused({ timeout: 30_000 });
      await pastKeyGuard(page);
      await page.keyboard.press("e");
      await expect(recordTitle(page, nextAbstract.title)).toBeFocused();
      // The views are tabs, or one menu beside an open panel: by the panel's toggle they are tabs.
      await page.getByTestId("pinned-toggle-right").getByRole("button").click();
      await page.getByRole("tab", { name: /^Full text/ }).click();
      await button(page, /^Start screening/).click();
      await expect(fullTextTitle(page, queue[0].title)).toBeFocused();
      await pastKeyGuard(page);
      await page.keyboard.press("e");
      await expect(question(page)).toBeVisible();
      await pastKeyGuard(page);
      await page.keyboard.press("4");
      await expect(fullTextTitle(page, queue[1].title)).toBeFocused();
      await expect.poll(() => reasonsStored(projectId)).toEqual(["Wrong outcome"]);
      const atTitle = async () =>
        (await storedAnswers(projectId, "title_abstract"))
          .filter((answer) => answer.assignment_id === abstract.assignment_id)
          .map(({ decision }) => decision);
      expect(await atTitle()).toEqual([]);
      release();
      await expect.poll(atTitle).toEqual(["exclude"]);

      // `U` here takes back the full-text answer, though the other one was stored later.
      await pastKeyGuard(page);
      await page.keyboard.press("u");
      await expect(fullTextTitle(page, queue[0].title)).toBeFocused();
      expect(await reasonsStored(projectId)).toEqual(["Wrong outcome", "withdrawn"]);
      expect(await atTitle()).toEqual(["exclude"]);

      await page.getByRole("tab", { name: /^Title & abstract/ }).click();
      await button(page, "Undo").click();
      await expect(recordTitle(page, abstract.title)).toBeFocused();
      expect(await atTitle()).toEqual(["exclude", "withdrawn"]);
      expect(await reasonsStored(projectId)).toEqual(["Wrong outcome", "withdrawn"]);
    });
  });
}
