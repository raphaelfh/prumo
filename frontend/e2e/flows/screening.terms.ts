import { randomUUID } from "node:crypto";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { ensurePdfObject, pdfBytes } from "../_fixtures/article-pdf";
import { login } from "../_fixtures/ensure-fixtures";
import {
  FIXTURE_PASSWORD,
  OWNER_EMAIL,
  OWNER_NAME,
  REVIEWER_B_EMAIL,
} from "../_fixtures/fixture-ids";
import { removeMade } from "../_fixtures/new-project";
import { decideByApi, pastKeyGuard } from "../_fixtures/screening-page";
import {
  answers,
  answerWith,
  countAnswers,
  decidedBy,
  fullTextTitle,
  headline,
  screeningUrl,
  idOf,
  onePersonDecides,
  openTitleList,
  panelView,
  projectToScreen,
  readyToAnswer,
  recordsOf,
  recordTitle,
  startButton,
  windowOf,
} from "../_fixtures/screening-title";
import { adminInsert, adminSelect, adminUpdate } from "../_fixtures/supabase-admin";

const PDF_KEY = "e2e-fixtures/full-text.pdf";
/** Both are names in every abstract of `projectToScreen`, so the protocol's terms mark something. */
const CRITERIA = { inclusion: ["Programme led by nurses"], exclusion: ["Usual care"] };

/** The underlined words of the open record, as they stand in it. */
const marks = (page: Page): Locator => page.locator("article [data-key-term-text] [data-key-term]");
const lit = (page: Page): Locator => page.locator('article [data-key-term="lit"]');
const termsView = (page: Page): Locator => panelView(page, "Key terms");
/** The undo of a word just added stands in the record, and in the panel while its view is open. */
const undoOf = (within: Page | Locator, term: string): Locator =>
  within.getByRole("button", { name: new RegExp(`^Undo.*“${term}”`) });

/** A project whose protocol has the two criteria. */
async function withCriteria(page: Page, label: string, records: number): Promise<string> {
  const projectId = await projectToScreen(page, label, records);
  await adminUpdate("projects", `id=eq.${projectId}`, { eligibility_criteria: CRITERIA });
  return projectId;
}

async function openRecord(page: Page, projectId: string, title: string): Promise<void> {
  await openTitleList(page, projectId);
  await startButton(page).click();
  await expect(recordTitle(page, title)).toBeFocused({ timeout: 30_000 });
  await readyToAnswer(page);
}

/** A double press on a word of the abstract, which selects it. */
async function selectWord(page: Page, word: string): Promise<void> {
  const at = await page.locator("article").evaluate((article, wanted) => {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(wanted);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + wanted.length);
      node.parentElement!.scrollIntoView({ block: "center" });
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    return null;
  }, word);
  expect(at, `"${word}" is in the record`).not.toBeNull();
  await page.mouse.dblclick(at!.x, at!.y);
  await expect(page.getByRole("menu", { name: "Add as key term to" })).toBeVisible();
}

/** The next change of a word that the page sends, whatever kind. */
const termSaved = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === "POST" && /\/terms(\/changes)?$/.test(r.url()));

const wordsStored = async (projectId: string) =>
  (await adminSelect<{ kind: string; term: string | null }>("screening_terms", `project_id=eq.${projectId}&order=created_at`)).map(
    ({ kind, term }) => [kind, term],
  );

/**
 * Key terms on projects of their own, run by `screening.ui.e2e.ts`: the protocol's words underlined
 * and lit by a digit, a selected word added and taken back, the Key terms view by key, full text
 * where a digit does nothing and a word is found in the PDF, and two people who see each other's words
 * only once both have answered. Nothing asks an AI. Every test removes its project.
 */
export function termsTests() {
  test.describe("Key terms", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("words are underlined, 1 lights a criterion, a selected word is added by digit and by Undo gone", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const projectId = await withCriteria(page, "key terms", 2);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      await onePersonDecides(token, projectId);
      const [first, second] = await recordsOf(token, projectId, "title_abstract");
      const sent = countAnswers(page);
      await openRecord(page, projectId, first.title);
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses"]);
      await page.keyboard.press("1");
      await expect(lit(page)).toHaveText(["programme led by nurses"]);
      await page.keyboard.press("1");
      await expect(lit(page)).toHaveCount(0);

      await selectWord(page, "assessors");
      let saved = termSaved(page);
      await page.keyboard.press("2");
      expect((await saved).ok()).toBe(true);
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses", "assessors"]);
      await expect(lit(page)).toHaveCount(0); // the digit was the menu's
      saved = termSaved(page);
      await undoOf(page, "assessors").first().click();
      expect((await saved).ok()).toBe(true);
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses"]);

      await selectWord(page, "assessors");
      saved = termSaved(page);
      await page.keyboard.press("1");
      expect((await saved).ok()).toBe(true);
      await page.keyboard.press("w");
      const view = termsView(page);
      await expect(view).toBeVisible();
      saved = termSaved(page);
      await view.getByRole("button", { name: "Remove assessors", exact: true }).click();
      expect((await saved).ok()).toBe(true);
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses"]);
      saved = termSaved(page);
      await view.getByRole("button", { name: /^Undo.*“assessors”/ }).last().click();
      expect((await saved).ok()).toBe(true);
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses", "assessors"]);
      expect(await wordsStored(projectId)).toEqual([
        ["added", "assessors"],
        ["removed", null],
        ["added", "assessors"],
        ["removed", null],
        ["restored", "assessors"],
      ]);

      // Not one of those keys was an answer, and the next record has the word too.
      expect(sent()).toBe(0);
      await expect(page.getByText("Answer keys wait while Key terms is open. Esc closes it.")).toBeVisible();
      await page.keyboard.press("w");
      await expect(view).toBeHidden();
      await answerWith(page, "i");
      await expect(recordTitle(page, second.title)).toBeVisible();
      await expect(marks(page)).toHaveText(["usual care", "programme led by nurses", "assessors"]);
    });

    test("full text: a digit outside the question does nothing, and a word is found in the PDF", async ({ browser }) => {
      const page = await windowOf(browser, OWNER_EMAIL);
      const projectId = await withCriteria(page, "key terms in a PDF", 1);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      await onePersonDecides(token, projectId);
      const [record] = await recordsOf(token, projectId, "title_abstract");
      await decideByApi(token, record.assignment_id, "include");
      await ensurePdfObject(PDF_KEY, pdfBytes({ pages: 3, width: 612, height: 792 }));
      await adminInsert("article_files", [
        {
          project_id: projectId,
          article_id: record.article_id,
          file_type: "pdf",
          file_role: "MAIN",
          storage_key: PDF_KEY,
          original_filename: "key-terms.pdf",
        },
      ]);
      const sent = countAnswers(page);
      await page.goto(`${screeningUrl(projectId)}&screeningTab=full_text`);
      await startButton(page).click({ timeout: 30_000 });
      await expect(fullTextTitle(page, record.title)).toBeFocused({ timeout: 30_000 });
      await expect(page.locator("[data-pdf-viewer-body] canvas").first()).toBeVisible({ timeout: 30_000 });
      await pastKeyGuard(page);
      await page.keyboard.press("1");
      await expect(lit(page)).toHaveCount(0);
      await page.keyboard.press("w");
      await termsView(page).getByRole("button", { name: "Find Usual care in the PDF", exact: true }).click();
      await expect(page.getByLabel("Search query", { exact: true })).toHaveValue("Usual care");
      expect(sent()).toBe(0);
      await expect(answers(page)).toBeVisible();
    });

    test("two people: a word shows to the other only once both have answered", async ({ browser }) => {
      const owner = await windowOf(browser, OWNER_EMAIL);
      const projectId = await withCriteria(owner, "key terms of two", 1);
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
      await adminInsert("project_members", [{ project_id: projectId, user_id: idOf(reviewerToken), role: "reviewer" }]);
      await decidedBy(ownerToken, projectId, "two_people");
      const [record] = await recordsOf(ownerToken, projectId, "title_abstract");
      await openRecord(owner, projectId, record.title);
      await selectWord(owner, "assessors");
      const saved = termSaved(owner);
      await owner.keyboard.press("1");
      expect((await saved).ok()).toBe(true);
      await expect(marks(owner)).toHaveCount(3);

      const reviewer = await windowOf(browser, REVIEWER_B_EMAIL);
      await openRecord(reviewer, projectId, record.title);
      await expect(marks(reviewer)).toHaveText(["usual care", "programme led by nurses"]);
      await reviewer.keyboard.press("w");
      const view = termsView(reviewer);
      await expect(view.getByText("terms you add show only to you until you have both answered")).toBeVisible();
      await expect(view).not.toContainText("assessors");
      await expect(view).not.toContainText(OWNER_NAME);

      // Both answers as given an hour ago: past the time in which a pair's last answers are held.
      const answeredAt = new Date(Date.now() - 3_600_000).toISOString();
      await adminInsert(
        "screening_decisions",
        [ownerToken, reviewerToken].map((token) => ({
          id: randomUUID(),
          assignment_id: record.assignment_id,
          reviewer_id: idOf(token),
          decision: "include",
          created_at: answeredAt,
        })),
      );
      await reviewer.goto(`${screeningUrl(projectId)}&article=${record.article_id}`);
      await expect(marks(reviewer)).toHaveText(["usual care", "programme led by nurses", "assessors"], { timeout: 30_000 });
      await reviewer.keyboard.press("w");
      await expect(view.getByRole("listitem").filter({ hasText: "assessors" })).toContainText(`${OWNER_NAME}'s`);
      // Without a record open it stays the person's own.
      await openTitleList(reviewer, projectId);
      await expect(headline(reviewer)).toBeVisible();
      await reviewer.keyboard.press("w");
      await expect(view).toContainText("Programme led by nurses");
      await expect(view).not.toContainText("assessors");
    });
  });
}
