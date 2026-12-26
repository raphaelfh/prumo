/**
 * Title/abstract screening end to end on the list-first workspace, on its own
 * project (SCREENING_PROJECT_ID): the owner lands on Settings (first run),
 * picks two people at title/abstract and no full-text step, removes the exact-PMID
 * copy on the Duplicates sub-view by keyboard (S, U, S again), which leaves
 * four records in the queue (nobody enrolls: an article is in screening from the
 * moment it exists); reviewer B includes all four by keyboard, from the one after
 * Delta in queue order so Delta comes last (the panel auto-advances), takes the last
 * answer back and gives it again;
 * reviewer C decides by API, Delta last (agreeing on Alpha and Gamma, disagreeing
 * on Beta); reviewer B, one of the pair, opens Second look and records reviewer C's
 * answer on Beta. Alpha, Beta and Gamma are released by their authors' later answer;
 * Delta still reads waiting. Then the owner turns full text on (one person) through
 * Who decides, and the two title/abstract includes are already there; reviewer B opens the
 * first report with its PDF and excludes it with a reason, rules the report without
 * a PDF "not retrieved"; the same reviewer opens the Missing PDFs deep link and
 * attaches a PDF to the not-retrieved report from its Abstract view (the outcome
 * stays); the PRISMA tab counts the outcomes of both phases. The AI test seeds an AI
 * pre-screen by service role and covers the owner's Calibration sub-view and the
 * one-way visibility switch. The Duplicates tests cover a rule's removal with Restore on a
 * phone, a group of three, a confirmation, a copy held out of the queue and the layout. Another types
 * an article in the browser form and finds it in To screen. The next one links two reports into one study from the
 * Related view, reads it as a reviewer and the PRISMA "Unique studies" line, and
 * reverses the link. The last test reads the Reporting outputs (diagram, methods
 * text, audit log, quality summary) on the clean state and proves the audit log is
 * manager-only.
 *
 * Runs in `local-ui` (CI's "Frontend E2E (ephemeral stack)"). Serial: the
 * second test proves `resetScreeningProject` returns the project to a clean
 * state after the full flow, so a persisted database can run it again.
 */
import { expect, test, type Page } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { pdfBytes } from "../_fixtures/article-pdf";
import { loginViaUiAs } from "../_fixtures/auth";
import { login } from "../_fixtures/ensure-fixtures";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import {
  FIXTURE_PASSWORD,
  OWNER_EMAIL,
  REVIEWER_B_EMAIL,
  REVIEWER_C_EMAIL,
  SCREENING_ARTICLES,
  SCREENING_PROJECT_ID,
} from "../_fixtures/fixture-ids";
import { resetScreeningProject } from "../_fixtures/screening";
import { seedAiPrescreen } from "../_fixtures/screening-ai";
import {
  answerByKey,
  apiGet,
  decideByApi,
  DUPLICATES_URL,
  groupHeading,
  pastKeyGuard,
  PRISMA_URL,
  type RecordsResponse,
  SCREENING_URL,
} from "../_fixtures/screening-page";
import { duplicatesTests } from "./screening.duplicates";

const [ALPHA, BETA, GAMMA, , DELTA] = SCREENING_ARTICLES;
const FULL_TEXT_URL = `${SCREENING_URL}&screeningTab=full_text`;
const CALIBRATION_URL = `${SCREENING_URL}&screeningTab=calibration`;
const SETTINGS_URL = `${SCREENING_URL}&screeningTab=settings`;
const RECORD_TITLE = /^E2E Screening (Alpha|Beta|Gamma|Delta)$/;

interface ConfigResponse {
  reviewer_count: number | null;
  enrolled: number;
}

interface PrismaResponse {
  screened: number;
  not_yet_screened: number;
  other_removed: number;
}

/** Wait for the next decision POST of the screening panel. */
function decisionSaved(page: Page) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/screening\/assignments\/[^/]+\/decisions$/.test(r.url()),
  );
}

/** The title of the record open in the panel (its `h2`). */
async function openRecordTitle(page: Page, after?: string): Promise<string> {
  const heading = page.getByRole("heading", { name: RECORD_TITLE });
  await expect(heading).toBeVisible();
  // The decision is saved before the panel shows the next record.
  if (after !== undefined) await expect(heading).not.toHaveText(after);
  return (await heading.textContent()) ?? "";
}

/**
 * Press "1" (include) on the record in the panel and wait for the decision's
 * response. The buttons are enabled only once the assignment read settled,
 * which is also when the panel's decision-key listener is armed.
 */
async function includeOpenRecord(page: Page) {
  await expect(page.getByRole("button", { name: "Include", exact: true })).toBeEnabled();
  await pastKeyGuard(page);
  const saved = decisionSaved(page);
  await page.keyboard.press("1");
  expect((await saved).status()).toBe(200);
}

async function whoDecides(page: Page, phase: "title and abstract" | "full text", option: string) {
  await page
    .getByRole("radiogroup", { name: `Who decides: ${phase}` })
    .getByRole("radio", { name: option, exact: true })
    .check();
}

/** Save is enabled only once the server has said what the change moves. */
async function saveWhoDecides(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved who decides")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetScreeningProject();
});

test("screens as a pair, settles a second look and reads PRISMA", async ({ browser }) => {
  test.setTimeout(180_000);

  // 1. Owner: the first run lands on Settings; two people at title/abstract, no
  //    full-text step; merge the duplicate pair (Alpha is the oldest, so the
  //    suggested keeper), which leaves four records in the queue.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(SCREENING_URL);
  await expect(owner).toHaveURL(/[?&]screeningTab=settings\b/);
  await whoDecides(owner, "title and abstract", "Two people decide, without seeing each other's answers");
  await whoDecides(owner, "full text", "No full-text step");
  await saveWhoDecides(owner);

  await owner.goto(DUPLICATES_URL);
  await expect(owner.getByRole("tab", { name: "Duplicates 1", exact: true })).toBeVisible();
  await expect(groupHeading(owner, 1, 1)).toBeVisible();
  await expect(owner.getByRole("group", { name: "Kept, Manual" })).toContainText(ALPHA.title);
  await answerByKey(owner, "s");
  await expect(owner.getByText("No duplicates to compare.")).toBeVisible();
  await expect(owner.getByRole("tab", { name: "Duplicates", exact: true })).toBeVisible();
  await owner.keyboard.press("u");
  await expect(groupHeading(owner, 1, 1)).toBeVisible();
  await answerByKey(owner, "s");
  await expect(owner.getByText("No duplicates to compare.")).toBeVisible();

  await owner.goto(SCREENING_URL);
  await expect(owner.getByRole("tab", { name: "To screen 4", exact: true })).toBeVisible();
  await expect(owner.getByRole("tab", { name: "All 4", exact: true })).toBeVisible();

  // 2. Reviewer B: "Start screening" opens the first record of the queue. Its order is
  //    md5 of the assignment id, new on every run, so B reads it and starts on the record
  //    after Delta: "1" includes, the panel advances and wraps, and Delta is answered
  //    last, so it is the one answer still held at the end of step 3.
  const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  const { rows } = await apiGet<RecordsResponse>(
    `/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`,
    reviewerToken,
  );
  const queue = [...rows]
    .sort((a, b) => a.queue_rank - b.queue_rank)
    .map((row): string => SCREENING_ARTICLES.find((article) => article.id === row.article_id)!.title);
  expect(queue).toHaveLength(4);
  const fromAfterDelta = queue.indexOf(DELTA.title) + 1;
  const order = [...queue.slice(fromAfterDelta), ...queue.slice(0, fromAfterDelta)];
  const reviewerContext = await browser.newContext();
  const reviewer = await reviewerContext.newPage();
  await loginViaUiAs(reviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await reviewer.goto(SCREENING_URL);
  await reviewer.getByRole("button", { name: "Start screening" }).click();
  expect(await openRecordTitle(reviewer)).toBe(queue[0]);
  await reviewer.getByRole("button", { name: "Toggle the record panel" }).click();
  await reviewer.getByRole("button", { name: order[0], exact: true }).click();
  await expect(reviewer.getByRole("heading", { name: order[0], exact: true })).toBeVisible();
  let current = order[0];
  await includeOpenRecord(reviewer);
  current = await openRecordTitle(reviewer, current);
  await expect(reviewer.getByTestId("next-record-announcement")).toHaveText(`Next record: ${current}`);
  for (const title of order.slice(1, -1)) {
    expect(current).toBe(title);
    await includeOpenRecord(reviewer);
    current = await openRecordTitle(reviewer, current);
  }
  expect(current).toBe(DELTA.title);
  await includeOpenRecord(reviewer);
  // The panel opened maximized over the list; closing it shows the progress strip.
  await reviewer.getByRole("button", { name: "Toggle the record panel" }).click();
  await expect(reviewer.getByText(/you: 0 left/)).toBeVisible();
  // Undo opens the last record again; B gives the same answer.
  await reviewer.getByRole("button", { name: "Undo last answer", exact: true }).click();
  await expect(reviewer.getByRole("heading", { name: DELTA.title, exact: true })).toBeVisible();
  await includeOpenRecord(reviewer);

  // 3. Reviewer C by API: agrees on Alpha and Gamma, disagrees on Beta, Delta last.
  const reviewerCToken = await login(REVIEWER_C_EMAIL, FIXTURE_PASSWORD);
  const records = await apiGet<RecordsResponse>(
    `/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`,
    reviewerCToken,
  );
  const assignmentOf = (articleId: string) => {
    const row = records.rows.find((r) => r.article_id === articleId);
    expect(row, `no record for ${articleId}`).toBeTruthy();
    return row!.assignment_id;
  };
  await decideByApi(reviewerCToken, assignmentOf(ALPHA.id), "include");
  await decideByApi(reviewerCToken, assignmentOf(GAMMA.id), "include");
  await decideByApi(reviewerCToken, assignmentOf(BETA.id), "exclude");
  await decideByApi(reviewerCToken, assignmentOf(DELTA.id), "include");
  const after = await apiGet<RecordsResponse>(
    `/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`,
    reviewerCToken,
  );
  const statusOf = (articleId: string) => after.rows.find((r) => r.article_id === articleId)?.status;
  expect([ALPHA, BETA, GAMMA, DELTA].map((a) => statusOf(a.id))).toEqual([
    "included",
    "conflict",
    "included",
    "waiting",
  ]);

  // 4. Reviewer B, one of the pair: Second look is now the view they land on.
  //    Their own answer is "You", reviewer C's "Reviewer A"; B records C's.
  await reviewer.goto(SCREENING_URL);
  await expect(reviewer.getByRole("tab", { name: "Second look 1", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await reviewer.getByRole("button", { name: BETA.title, exact: true }).click();
  const panel = reviewer.getByTestId("screening-shell-panel");
  await expect(panel.getByRole("heading", { name: BETA.title, exact: true })).toBeVisible();
  await expect(panel.getByText("You", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Use Reviewer A's decision" }).click();
  await expect(reviewer.getByText("Saved what was agreed")).toBeVisible();
  await expect(panel.getByText("Excluded", { exact: true })).toBeVisible();
  await reviewerContext.close();

  // 5. Owner: the full-text step turns on through Who decides; the two
  //    title/abstract includes are in full text by themselves.
  await owner.goto(SETTINGS_URL);
  await whoDecides(owner, "full text", "One person decides");
  await saveWhoDecides(owner);
  await owner.getByRole("tab", { name: "Title/abstract" }).click();
  await expect(owner.getByText("2 in full text →")).toBeVisible();
  await owner.getByRole("tab", { name: "Full text" }).click();
  await expect(owner).toHaveURL(/[?&]screeningTab=full_text\b/);
  await expect(owner.getByRole("tab", { name: "All 2", exact: true })).toBeVisible();

  // 6. Reviewer B at full text: the first report opens maximized. The one
  //    with a PDF shows the viewer and is excluded with a reason by key "2";
  //    the one without says so and is ruled "not retrieved".
  const ftContext = await browser.newContext();
  const ftReviewer = await ftContext.newPage();
  await loginViaUiAs(ftReviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await ftReviewer.goto(FULL_TEXT_URL);
  await ftReviewer.getByRole("button", { name: "Start screening" }).click();
  let answered: string | undefined;
  for (let report = 0; report < 2; report++) {
    const title = await openRecordTitle(ftReviewer, answered);
    answered = title;
    expect([ALPHA.title, GAMMA.title]).toContain(title);
    if (title === ALPHA.title) {
      await expect(ftReviewer.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
      await expect(ftReviewer.getByRole("button", { name: "Include", exact: true })).toBeEnabled();
      await pastKeyGuard(ftReviewer);
      await ftReviewer.keyboard.press("2");
      const saved = decisionSaved(ftReviewer);
      await ftReviewer.getByRole("button", { name: "Wrong outcome" }).click();
      expect((await saved).status()).toBe(200);
    } else {
      await expect(ftReviewer.getByText("No PDF attached")).toBeVisible();
      const saved = decisionSaved(ftReviewer);
      await ftReviewer.getByRole("button", { name: "Report not retrieved" }).click();
      expect((await saved).status()).toBe(200);
    }
  }

  // 6b. Missing PDFs: Gamma has no PDF and was ruled "not retrieved". The deep link
  //     lists every status (the count covers every row); attaching from the
  //     Abstract view leaves the outcome alone. Nothing is asserted on the page
  //     while the attach dialog is open (Radix hides it from role queries).
  await ftReviewer.goto(`${FULL_TEXT_URL}&pdf=missing&status=all`);
  await expect(ftReviewer.getByRole("button", { name: "Missing PDFs (1)", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(ftReviewer.getByRole("button", { name: GAMMA.title, exact: true })).toBeVisible();
  await expect(ftReviewer.getByRole("button", { name: ALPHA.title, exact: true })).toHaveCount(0);
  await ftReviewer.getByRole("button", { name: GAMMA.title, exact: true }).click();
  await ftReviewer.getByRole("button", { name: "Attach PDF", exact: true }).click();
  await ftReviewer.getByLabel("Select Files").setInputFiles({
    name: "gamma.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdfBytes()),
  });
  // The CI stack has no Celery worker: the API registers the file, cannot schedule the
  // parse, and answers 201 with the row saved as parse_failed. The dialog says so (a
  // warning, not a success) and stays open; the panel is read back from the server after
  // a reload, not from the dialog's close.
  const registered = ftReviewer.waitForResponse(
    (r) => r.request().method() === "POST" && /\/articles\/[^/]+\/files$/.test(r.url()),
    { timeout: 90_000 },
  );
  await ftReviewer.getByRole("button", { name: /Upload 1 file/ }).click();
  expect((await registered).status()).toBe(201);
  await ftReviewer.goto(`${FULL_TEXT_URL}&status=all`);
  await ftReviewer.getByRole("button", { name: GAMMA.title, exact: true }).click();
  // A MAIN exists now, whatever its parse state: the report still says the outcome is unchanged.
  await expect(ftReviewer.getByText(/The outcome stays Not retrieved/)).toBeVisible();
  await expect(ftReviewer.getByRole("button", { name: "Missing PDFs (0)", exact: true })).toBeVisible();
  await ftContext.close();

  // 7. Owner: PRISMA counts the outcomes of both phases.
  await owner.goto(PRISMA_URL);
  await expect(owner.getByRole("heading", { name: "PRISMA counts" })).toBeVisible();
  // total = 5 articles, removed = 1 (the merged duplicate), in screening = 4.
  for (const name of [
    "Manual 5", // every project article is manual-sourced, removed ones included
    "Records identified 5", // identified_total = sum of the source counts = total
    "Duplicates removed 1", // identified_total - total + removed = 5 - 5 + 1
    "Records screened 4", // records with an answer, Delta's held pair included
    "Not yet screened 0",
    "Records excluded 1", // Beta, ruled exclude
    "Reports sought for retrieval 2", // Alpha and Gamma, included by both; Delta still waits
    "Reports not retrieved 1",
    "Reports excluded 1",
    "Reports included 0",
  ]) {
    await expect(owner.getByRole("row", { name, exact: true })).toBeVisible();
  }
  await ownerContext.close();
});

test("a reset after the full flow starts clean", async () => {
  await resetScreeningProject();
  const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);

  const config = await apiGet<ConfigResponse>(`/projects/${SCREENING_PROJECT_ID}/screening/config`, ownerToken);
  expect(config.reviewer_count).toBeNull();
  expect(config.enrolled).toBe(5); // every article is in title/abstract screening

  const prisma = await apiGet<PrismaResponse>(`/projects/${SCREENING_PROJECT_ID}/prisma`, ownerToken);
  expect(prisma.screened).toBe(0);
  expect(prisma.not_yet_screened).toBe(0); // nothing has begun: nothing waits to be screened
  expect(prisma.other_removed).toBe(5); // total - screened - removed = 5 - 0 - 0
});

duplicatesTests();

/**
 * External selection, on the clean state the reset test above just proved:
 * the five articles exist, nothing has begun and none is excluded or removed, so Beta
 * previews as "will enter". The owner marks it with a source, the Articles
 * toolbar shows "External selection (1)", PRISMA lists it on its own line
 * with the literal "Not recorded"; reviewer B sees the entry but no mark
 * action; the owner removes it from the sheet and the entry disappears. Placed
 * after every other test of this file so no PRISMA count asserted above sees
 * it; removing the selection leaves nothing behind, and the next run's
 * `beforeAll` reset deletes the articles (the selection cascades).
 * Nothing is asserted on the page behind an open dialog or sheet.
 */
test("marks a report as selected outside prumo, shows it, and removes it", async ({ browser }) => {
  test.setTimeout(120_000);
  const articlesUrl = `/projects/${SCREENING_PROJECT_ID}?tab=articles`;
  const entry = (n: number) => `External selection (${n})`;

  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(articlesUrl);
  // No selection yet: the entry renders nothing at zero.
  await expect(owner.getByRole("checkbox", { name: `Select ${BETA.title}`, exact: true })).toBeVisible();
  await expect(owner.getByRole("button", { name: entry(0), exact: true })).toHaveCount(0);

  // Mark Beta. The date input is type="date": ISO text fills it.
  await owner.getByRole("checkbox", { name: `Select ${BETA.title}`, exact: true }).check();
  await owner.getByRole("button", { name: "Mark as externally selected", exact: true }).click();
  const mark = owner.getByRole("dialog", { name: "Mark as externally selected", exact: true });
  await expect(mark.getByText("1 report will be selected", { exact: true })).toBeVisible();
  await expect(
    mark.getByRole("list", { name: "Reports that will enter the external scope" }).getByText(BETA.title, { exact: true }),
  ).toBeVisible();
  await mark.getByRole("textbox", { name: "Source", exact: true }).fill("Hand search");
  await mark.getByRole("textbox", { name: "Selection date", exact: true }).fill("2026-03-12");
  await mark.getByRole("button", { name: "Select reports", exact: true }).click();
  await expect(mark).toBeHidden();
  await expect(owner.getByRole("button", { name: entry(1), exact: true })).toBeVisible();

  // PRISMA: nothing is screened here, so the section sits in the empty-state notice.
  await owner.goto(PRISMA_URL);
  await expect(owner.getByRole("heading", { name: "Selected outside prumo", exact: true })).toBeVisible();
  await expect(owner.getByRole("row", { name: /^Selected outside prumo \(Hand search, .+\) 1$/ })).toBeVisible();
  await expect(owner.getByRole("row", { name: "Screened before selection Not recorded", exact: true })).toBeVisible();

  // Reviewer B reads the entry but is offered no mark action.
  const reviewerContext = await browser.newContext();
  const reviewer = await reviewerContext.newPage();
  await loginViaUiAs(reviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await reviewer.goto(articlesUrl);
  await expect(reviewer.getByRole("button", { name: entry(1), exact: true })).toBeVisible();
  await reviewer.getByRole("checkbox", { name: `Select ${GAMMA.title}`, exact: true }).check();
  await expect(reviewer.getByText("1 selected", { exact: true })).toBeVisible();
  await expect(reviewer.getByRole("button", { name: "Mark as externally selected", exact: true })).toHaveCount(0);
  await reviewerContext.close();

  // Owner removes it from the sheet; the alert dialog confirms.
  await owner.goto(articlesUrl);
  await owner.getByRole("button", { name: entry(1), exact: true }).click();
  const sheet = owner.getByRole("dialog", { name: "External selection", exact: true });
  await expect(sheet.getByText("Source: Hand search", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: `Remove ${BETA.title}`, exact: true }).click();
  const confirm = owner.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(sheet.getByText("No reports are externally selected.", { exact: true })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(owner.getByRole("button", { name: entry(0), exact: true })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: /^External selection \(/ })).toHaveCount(0);
  await ownerContext.close();
});

/**
 * The AI pre-screen, on the clean state the tests above leave (its own reset first). The CI stack
 * has no Celery worker and no model key, so nothing here starts or waits on a run: a cancelled run
 * with one `ok`, one `failed` and one unprocessed assignment is seeded by service role, and the
 * seeded state is asserted through the API before any UI step (a seeding failure then names itself).
 * The owner reads the run states on the Calibration sub-view and shows the suggestions through the
 * confirm dialog; the reviewer's API read carries no suggestion before, and the `ok` one only after.
 * Nothing is asserted on the page behind the open alert dialog. The record panel's own rendering of
 * a suggestion is covered by its unit tests, not here.
 */
test("the AI pre-screen stays hidden until a manager shows it, and reports each state", async ({ browser }) => {
  test.setTimeout(120_000);
  await resetScreeningProject();
  const api = loadE2EEnv().apiUrl;
  const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  const send = async (token: string, method: string, path: string, body: unknown) => {
    const res = await fetch(`${api}/api/v1${path}`, {
      method,
      headers: authHeaders(token, createTraceId("e2e-screening-ai")),
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.clone().text() };
  };

  // One person per record; the run covers three records that are not a duplicate.
  const configured = await send(ownerToken, "PUT", `/projects/${SCREENING_PROJECT_ID}/screening/policy`, {
    title_abstract: "one_person",
    full_text: "one_person",
    expected_title_abstract_id: null,
    expected_full_text_id: null,
    confirmed_affected: null,
  });
  expect(configured.status, configured.text).toBe(200);
  const records = await apiGet<RecordsResponse>(
    `/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`,
    reviewerToken,
  );
  const assignmentOf = (articleId: string) => {
    const row = records.rows.find((r) => r.article_id === articleId);
    expect(row, `no record for ${articleId}`).toBeTruthy();
    return row!.assignment_id;
  };
  const [okId, failedId, unprocessedId] = [ALPHA, BETA, GAMMA].map((a) => assignmentOf(a.id));
  await seedAiPrescreen({ ok: okId, failed: failedId, unprocessed: unprocessedId });

  // The seeded state, through the API, before any UI step.
  const state = await apiGet<{
    ai_visible: boolean;
    run: { active: boolean; counts: Record<string, number> } | null;
  }>(`/projects/${SCREENING_PROJECT_ID}/screening/ai-run`, ownerToken);
  expect(state.ai_visible).toBe(false);
  expect(state.run?.active).toBe(false);
  expect(state.run?.counts).toEqual({ total: 3, ok: 1, failed: 1, no_abstract: 0, unprocessed: 1 });
  const calibration = await apiGet<{ keys: unknown[] }>(
    `/projects/${SCREENING_PROJECT_ID}/screening/calibration`,
    ownerToken,
  );
  expect(calibration.keys).toHaveLength(1);

  // Hidden by default: the reviewer's read of the record carries no suggestion.
  type AssignmentRead = {
    ai_suggestion: { id: string; suggestion: string; criteria: Array<{ n: number; kind: string }> } | null;
  };
  const hidden = await apiGet<AssignmentRead>(`/screening/assignments/${okId}`, reviewerToken);
  expect(hidden.ai_suggestion).toBeNull();

  // The owner reads each run state and the report, then shows the suggestions.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(CALIBRATION_URL);
  const table = owner.getByRole("table", { name: "AI pre-screen outcomes", exact: true });
  await expect(table.getByRole("row", { name: "Done 1", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Needs attention 1", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Skipped 0", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Not run 1", exact: true })).toBeVisible();
  await expect(
    owner
      .getByRole("region", { name: "Calibration", exact: true })
      .getByRole("heading", { name: "e2e-model · prompt e2e · protocol revision 1", exact: true }),
  ).toBeVisible();

  const toggle = owner.getByRole("switch", { name: "Show AI suggestions to reviewers", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  const confirm = owner.getByRole("alertdialog");
  const flipped = owner.waitForResponse(
    (r) => r.request().method() === "PUT" && /\/screening\/ai-visibility$/.test(r.url()),
  );
  await confirm.getByRole("button", { name: "Show to reviewers", exact: true }).click();
  expect((await flipped).status()).toBe(200);
  await expect(confirm).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
  await expect(toggle).toBeDisabled();
  await ownerContext.close();

  // The reviewer now receives the `ok` suggestion, with the criteria's kinds, and no other.
  const shown = await apiGet<AssignmentRead>(`/screening/assignments/${okId}`, reviewerToken);
  expect(shown.ai_suggestion?.suggestion).toBe("include");
  expect(shown.ai_suggestion?.criteria.map((c) => `${c.n}:${c.kind}`)).toEqual(["1:inclusion", "2:exclusion"]);
  for (const id of [failedId, unprocessedId]) {
    const other = await apiGet<AssignmentRead>(`/screening/assignments/${id}`, reviewerToken);
    expect(other.ai_suggestion).toBeNull();
  }

  // A decision claiming a suggestion that is not the one shown is refused as stale.
  const stale = await send(reviewerToken, "POST", `/screening/assignments/${okId}/decisions`, {
    decision: "include",
    ai_suggestion_id: "00000000-0000-4000-8000-000000000000",
  });
  expect(stale.status, stale.text).toBe(409);
});

/**
 * An article typed in the browser form is written straight to the database, past the API: the
 * database itself puts it in screening. A project that screens (one person, set here) lists it in
 * To screen on the next load, with no other step. The copy of the waiting duplicate pair is held
 * out of the queue, so the five fixture articles leave four there, and the typed one is the fifth.
 */
for (const [width, height, touch] of [
  [1440, 900, false],
  [390, 844, true],
] as const) {
  test(`an article typed in the browser form is in To screen on the next load, at ${width}`, async ({ browser }) => {
    test.setTimeout(120_000);
    await resetScreeningProject();
    const title = "E2E Screening Typed In The Form";
    const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
    const configured = await fetch(`${loadE2EEnv().apiUrl}/api/v1/projects/${SCREENING_PROJECT_ID}/screening/policy`, {
      method: "PUT",
      headers: authHeaders(ownerToken, createTraceId("e2e-screening-typed")),
      body: JSON.stringify({
        title_abstract: "one_person",
        full_text: "one_person",
        expected_title_abstract_id: null,
        expected_full_text_id: null,
      }),
    });
    expect(configured.status, await configured.clone().text()).toBe(200);

    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`${SCREENING_URL}&screeningTab=title_abstract`);
    await expect(page.getByRole("tab", { name: "To screen 4", exact: true })).toBeVisible();
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=articles`);
    await page.getByRole("button", { name: "Add article", exact: true }).click();
    await page.getByRole("button", { name: "Title *", exact: true }).click();
    await page.getByRole("textbox", { name: "Title *", exact: true }).fill(title);
    await page.getByRole("button", { name: "Create article", exact: true }).click();
    // The form is gone once the article is saved: on a phone its panel closes, elsewhere it is empty.
    const panel = page.getByTestId("articles-shell-panel");
    const saved = { timeout: 15_000 };
    if (touch) await expect(panel).toHaveCount(0, saved);
    else await expect(panel).toContainText("No article selected", saved);
    await expect(page.getByTestId("articles-shell-list").getByText(title, { exact: true })).toBeVisible();

    await page.goto(`${SCREENING_URL}&screeningTab=title_abstract`);
    await expect(page.getByRole("tab", { name: "To screen 5", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
    await context.close();
    await resetScreeningProject();
  });
}

/**
 * Related publications, last of the file and on its own clean state (its own reset first, which also
 * clears the studies and `settings.reporting`). The owner opens Alpha's panel, links Beta to it from
 * the Related view, and the study lists both reports. A reviewer reads the same study and is offered
 * no write: asserted in the panel and through the API (403 on both writes). The PRISMA line says "Not
 * verified" until the manager verifies; that write, the reviewer's refusal and the number are asserted
 * through the API (the unit tests drive the button), and the UI is read back after a reload. The owner
 * then reverses Beta's link and the history names it. The project is not screened here, so the PRISMA
 * line sits in the empty-state notice and verifies to 0. Nothing is asserted on the page behind an
 * open dialog: every assertion waits for it to be hidden first.
 */
test("links related reports into one study, verifies the unique-studies count and reverses the link", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  await resetScreeningProject();
  const relatedUrl = (articleId: string) =>
    `/projects/${SCREENING_PROJECT_ID}?tab=articles&articleEditor=edit&articleId=${articleId}`;
  const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  const write = async (token: string, method: string, path: string, body: unknown) => {
    const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1${path}`, {
      method,
      headers: authHeaders(token, createTraceId("e2e-studies")),
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.clone().text() };
  };
  interface StudiesResponse {
    studies: Array<{ label: string; reports: Array<{ article_id: string; role: string; removed_at: string | null }> }>;
  }
  interface PrismaStudies {
    studies_included: number | null;
    studies_reconciled_at: string | null;
    studies_current_reports: number | null;
  }
  const studiesPath = `/projects/${SCREENING_PROJECT_ID}/studies`;
  const reconciliationPath = `/projects/${SCREENING_PROJECT_ID}/reporting/reconciliation`;

  // 1. Owner: Alpha has no study; link Beta from the Related view.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(relatedUrl(ALPHA.id));
  await owner.getByRole("button", { name: "Related", exact: true }).click();
  await expect(owner.getByText("Not linked to a study", { exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Link a related report", exact: true }).click();
  const link = owner.getByRole("dialog", { name: "Link a related report", exact: true });
  await link.getByRole("searchbox", { name: "Search the project reports", exact: true }).fill("Beta");
  await link.getByRole("button", { name: BETA.title, exact: true }).click();
  await expect(link.getByRole("table", { name: "Compare the two reports", exact: true })).toBeVisible();
  await link.getByRole("textbox", { name: "Why are these one study?", exact: true }).fill("Same cohort and arms");
  await link.getByRole("button", { name: "Link reports", exact: true }).click();
  await expect(link).toBeHidden();
  const reports = owner.getByRole("list", { name: "Reports of this study", exact: true });
  await expect(reports.getByRole("listitem")).toHaveCount(2);
  await expect(reports.getByText(BETA.title, { exact: true })).toBeVisible();

  // 2. Reviewer: reads the study, no write action in the panel, 403 on both writes.
  const reviewerContext = await browser.newContext();
  const reviewer = await reviewerContext.newPage();
  await loginViaUiAs(reviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await reviewer.goto(`${relatedUrl(BETA.id)}&articleView=related`);
  await expect(
    reviewer.getByRole("list", { name: "Reports of this study", exact: true }).getByText(ALPHA.title, { exact: true }),
  ).toBeVisible();
  await expect(reviewer.getByText("Only project managers can link reports.", { exact: true })).toBeVisible();
  await expect(reviewer.getByRole("button", { name: "Link a related report", exact: true })).toHaveCount(0);
  await reviewerContext.close();
  const seenByReviewer = await apiGet<StudiesResponse>(studiesPath, reviewerToken);
  expect(seenByReviewer.studies).toHaveLength(1);
  expect(seenByReviewer.studies[0].reports.filter((r) => r.removed_at === null).map((r) => r.article_id).sort()).toEqual(
    [ALPHA.id, BETA.id].sort(),
  );
  const refusedStudy = await write(reviewerToken, "POST", studiesPath, {
    label: "Not allowed",
    reports: [{ article_id: GAMMA.id, role: "primary", justification: "Not allowed" }],
  });
  expect(refusedStudy.status, refusedStudy.text).toBe(403);
  const refusedVerify = await write(reviewerToken, "PUT", reconciliationPath, { reconciled: true });
  expect(refusedVerify.status, refusedVerify.text).toBe(403);

  // 3. PRISMA: not verified until a manager verifies (null, then a number, through the API).
  await owner.goto(PRISMA_URL);
  await expect(owner.getByRole("row", { name: "Unique studies Not verified", exact: true })).toBeVisible();
  const before = await apiGet<PrismaStudies>(`/projects/${SCREENING_PROJECT_ID}/prisma`, ownerToken);
  expect(before.studies_included).toBeNull();
  expect(before.studies_reconciled_at).toBeNull();
  const verified = await write(ownerToken, "PUT", reconciliationPath, { reconciled: true });
  expect(verified.status, verified.text).toBe(200);
  const after = await apiGet<PrismaStudies>(`/projects/${SCREENING_PROJECT_ID}/prisma`, ownerToken);
  expect(after.studies_included).toBe(0); // nothing is included here: the study has no included report
  expect(after.studies_reconciled_at).not.toBeNull();
  await owner.reload();
  await expect(owner.getByRole("row", { name: "Unique studies 0", exact: true })).toBeVisible();
  await expect(owner.getByText(/^Links verified on \w{3} \d{1,2}, \d{4}$/)).toBeVisible();
  const withdrawn = await write(ownerToken, "PUT", reconciliationPath, { reconciled: false });
  expect(withdrawn.status, withdrawn.text).toBe(200);
  const cleared = await apiGet<PrismaStudies>(`/projects/${SCREENING_PROJECT_ID}/prisma`, ownerToken);
  expect(cleared.studies_included).toBeNull();

  // 4. Owner reverses Beta's link: Alpha stays in the study, the history names Beta.
  await owner.goto(`${relatedUrl(ALPHA.id)}&articleView=related`);
  await owner.getByRole("button", { name: `Reverse link of ${BETA.title}`, exact: true }).click();
  const confirm = owner.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Reverse link", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(reports.getByRole("listitem")).toHaveCount(1);
  await expect(
    owner.getByRole("list", { name: "History", exact: true }).getByText(BETA.title, { exact: true }),
  ).toBeVisible();
  await ownerContext.close();
  const reversed = await apiGet<StudiesResponse>(studiesPath, ownerToken);
  expect(reversed.studies[0].reports.find((r) => r.article_id === BETA.id)?.removed_at).not.toBeNull();

  // Leave the project clean for the next run (studies do not cascade from articles).
  await resetScreeningProject();
});

/**
 * The Reporting outputs, last of the file and on its own clean state (its own reset first): nothing is
 * screened and nothing has begun, so the counts are the five articles. The CI stack has no Celery worker, so
 * nothing here waits on a job; every step is a read. The server-side facts are asserted through the
 * API first (a drifting count then names itself, not a locator): the PRISMA read carries no invariant
 * violation and a `screened_decided`, the Methods facts carry the same identified total, the quality
 * summary has no finalized report. The owner then opens each view from the "Reporting views" switcher
 * (the Audit log tab is offered to a manager only, the export is a CSV attachment); a reviewer sees no
 * Audit log tab, a pasted audit link falls back to the counts, and both audit endpoints answer 403.
 * The downloads are not clicked: the unit tests drive them, and a download event adds nothing here.
 */
test("the Reporting outputs read the same counts and keep the audit log to managers", async ({ browser }) => {
  test.setTimeout(150_000);
  await resetScreeningProject();
  const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  const get = (token: string, path: string) =>
    fetch(`${loadE2EEnv().apiUrl}/api/v1${path}`, {
      headers: authHeaders(token, createTraceId("e2e-outputs")),
    });
  interface PrismaOutputs {
    identified_total: number;
    screened_decided: number;
    invariant_violations: string[];
  }

  // 1. The server's facts, before any UI step.
  const prisma = await apiGet<PrismaOutputs>(`/projects/${SCREENING_PROJECT_ID}/prisma`, ownerToken);
  expect(prisma.invariant_violations).toEqual([]);
  expect(prisma.screened_decided).toBe(0);
  const methods = await apiGet<{ counts: { identified_total: number } }>(
    `/projects/${SCREENING_PROJECT_ID}/reporting/methods`,
    ownerToken,
  );
  expect(methods.counts.identified_total).toBe(prisma.identified_total);
  const quality = await apiGet<{ status: string }>(
    `/projects/${SCREENING_PROJECT_ID}/quality/summary?scope=all`,
    ownerToken,
  );
  expect(["no_template", "no_reports"]).toContain(quality.status);
  const exported = await get(ownerToken, `/projects/${SCREENING_PROJECT_ID}/audit/export?format=csv`);
  expect(exported.status, await exported.clone().text()).toBe(200);
  expect(exported.headers.get("content-type")).toContain("text/csv");

  // 2. Owner: Diagram, Methods and Audit log from the Reporting views.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(PRISMA_URL);
  const views = owner.getByRole("tablist", { name: "Reporting views", exact: true });
  await expect(views.getByRole("tab", { name: "Counts", exact: true })).toHaveAttribute("aria-selected", "true");
  await views.getByRole("tab", { name: "Diagram", exact: true }).click();
  await expect(owner.getByRole("img", { name: /PRISMA 2020 flow diagram/ })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Download SVG", exact: true })).toBeVisible();
  await views.getByRole("tab", { name: "Methods", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Methods text", exact: true })).toBeVisible();
  await expect(owner.getByText(/This is a draft built only from/)).toBeVisible();
  await expect(owner.getByText(new RegExp(`Records identified: ${prisma.identified_total}\\.`))).toBeVisible();
  await expect(owner.getByRole("button", { name: "Copy methods text", exact: true })).toBeVisible();
  await views.getByRole("tab", { name: "Audit log", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();

  // 3. Owner: the Quality Summary sits in its empty state (no template, or no finalized report).
  await owner.goto(`/projects/${SCREENING_PROJECT_ID}?tab=quality&qaTab=summary`);
  await expect(
    owner.getByText(/No assessment template is active|No reports with finalized assessments/),
  ).toBeVisible();
  await ownerContext.close();

  // 4. Reviewer: no Audit log tab, a pasted audit link shows the counts, both endpoints refuse.
  const reviewerContext = await browser.newContext();
  const reviewer = await reviewerContext.newPage();
  await loginViaUiAs(reviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await reviewer.goto(PRISMA_URL);
  const reviewerViews = reviewer.getByRole("tablist", { name: "Reporting views", exact: true });
  await expect(reviewerViews.getByRole("tab", { name: "Counts", exact: true })).toBeVisible();
  await expect(reviewerViews.getByRole("tab", { name: "Audit log", exact: true })).toHaveCount(0);
  await reviewer.goto(`${PRISMA_URL}&reportingTab=audit`);
  // Nothing is screened after the reset, so the counts render their empty state.
  await expect(reviewer.getByRole("heading", { name: "No records screened yet" })).toBeVisible();
  await expect(reviewer.getByRole("heading", { name: "Audit log", exact: true })).toHaveCount(0);
  await reviewerContext.close();
  for (const path of ["/audit", "/audit/export?format=csv"]) {
    const refused = await get(reviewerToken, `/projects/${SCREENING_PROJECT_ID}${path}`);
    expect(refused.status, `${path}: ${await refused.clone().text()}`).toBe(403);
  }
});
