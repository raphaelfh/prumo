/** What the tests of both screening phases share: the list, Setup, the record, its answers and projects of their own. */
import { expect, type Browser, type Locator, type Page, type Response } from "@playwright/test";

import { authHeaders } from "./api";
import { pdfBytes } from "./article-pdf";
import { loginViaUiAs } from "./auth";
import { createTraceId, loadE2EEnv } from "./env";
import { FIXTURE_PASSWORD } from "./fixture-ids";
import { createProject, made, uniqueName } from "./new-project";
import { apiGet, pastKeyGuard, type RecordsResponse } from "./screening-page";
import { adminInsert, adminSelect } from "./supabase-admin";

/** A person's own window, closed after the test; an action that finds nothing says so before the test's own time ends. */
export async function windowOf(browser: Browser, email: string, width = 1440, height = 900): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height } });
  made.windows.add(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await loginViaUiAs(page, email, FIXTURE_PASSWORD);
  return page;
}

/** The user a token was made for. */
export const idOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub as string;

/** Without a view: where it opens is decided on arrival. */
export const screeningUrl = (projectId: string) => `/projects/${projectId}?tab=screening`;

/** The heading over the list: "4 left", or that none is. */
export const headline = (page: Page): Locator => page.locator("[data-list-frame]").getByRole("heading", { level: 2 });
/** Which records the list shows, with how many each holds. */
export const showing = (page: Page, name: "To screen" | "Answered" | "All"): Locator =>
  page.getByRole("group", { name: "Articles shown" }).getByRole("button", { name: new RegExp(`^${name}`) });
export const answers = (page: Page): Locator => page.getByRole("group", { name: "Your answer" });
export const setupButton = (page: Page): Locator =>
  page.locator("header").getByRole("button", { name: "Setup", exact: true });
export const startButton = (page: Page): Locator => page.getByRole("button", { name: /^(Start|Continue)/ });
export const panelView = (page: Page, name: string): Locator => page.getByRole("complementary", { name, exact: true });

/** The record's title, which has the focus when it opens. A list keeps no heading of that name. */
export const recordTitle = (page: Page, name: string | RegExp): Locator =>
  page.locator("article").getByRole("heading", { name, exact: true });

/** The title of a full-text record, over its PDF: it has the focus when the record opens. */
export const fullTextTitle = (page: Page, name: string): Locator => page.getByRole("heading", { level: 2, name, exact: true });

/**
 * Upload one PDF in the dialog that is open, which then closes. The CI stack has no Celery worker: the
 * API registers the file, cannot schedule its parse and answers 201 all the same.
 */
export async function addPdfInDialog(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Add files to article" });
  await dialog.getByLabel("Select Files").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(pdfBytes()) });
  const registered = page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/articles\/[^/]+\/files$/.test(r.url()),
    { timeout: 90_000 },
  );
  await dialog.getByRole("button", { name: /Upload 1 file/ }).click();
  expect((await registered).status()).toBe(201);
  await expect(dialog).toBeHidden();
}

export async function openSetup(page: Page): Promise<Locator> {
  await setupButton(page).click();
  const setup = panelView(page, "Setup");
  // The section's first load, on a cold dev server.
  await expect(setup).toBeVisible({ timeout: 30_000 });
  return setup;
}

export async function whoDecides(page: Page, phase: "title and abstract" | "full text", option: string): Promise<void> {
  await page
    .getByRole("radiogroup", { name: `Who decides: ${phase}` })
    .getByRole("radio", { name: option, exact: true })
    .check();
}

/** Save waits for the server to say what the change moves. */
export async function saveWhoDecides(page: Page): Promise<void> {
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toHaveAttribute("aria-disabled", "false");
  await save.click();
  await expect(page.getByText("Saved who decides")).toBeVisible();
}

/** Who decides, the same in both phases, through the API: the project has begun before the page opens. */
export async function decidedBy(token: string, projectId: string, who: "one_person" | "two_people"): Promise<void> {
  const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/screening/policy`, {
    method: "PUT",
    headers: authHeaders(token, createTraceId("e2e-screening-policy")),
    body: JSON.stringify({
      title_abstract: who,
      full_text: who,
      expected_title_abstract_id: null,
      expected_full_text_id: null,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

export const onePersonDecides = (token: string, projectId: string) => decidedBy(token, projectId, "one_person");

const isAnswer = (method: string, url: string) =>
  method === "POST" && /\/screening\/assignments\/[^/]+\/decisions$/.test(url);
export const ANSWER_ROUTE = /\/screening\/assignments\/[^/]+\/decisions$/;

/** Wait for the response to the next answer. */
export function answerSaved(page: Page): Promise<Response> {
  return page.waitForResponse((r) => isAnswer(r.request().method(), r.url()));
}

/** Counts the answers the page sends from now on, whatever becomes of them. */
export function countAnswers(page: Page): () => number {
  let sent = 0;
  page.on("request", (request) => {
    if (isAnswer(request.method(), request.url())) sent += 1;
  });
  return () => sent;
}

/** One second with nothing sent: an answer leaves in the same tick as its key. */
export const quiet = (page: Page) => page.waitForTimeout(1_000);

/** The record's text is on screen and may be answered: the bar stands before it, and takes no answer until then. */
export async function readyToAnswer(page: Page): Promise<void> {
  // Three reads in a row on the first open: who decides, the records, the record.
  await expect(page.locator("article").getByRole("heading").first()).toBeVisible({ timeout: 30_000 });
  await pastKeyGuard(page);
}

/** Press an answer key on the open record, and wait until the server has it. */
export async function answerWith(page: Page, key: "e" | "m" | "i"): Promise<void> {
  await readyToAnswer(page);
  const saved = answerSaved(page);
  await page.keyboard.press(key);
  expect((await saved).status()).toBe(200);
}

interface AnswerPress {
  /** The record on screen when the key arrived; empty for none. */
  title: string;
  /** Nothing on screen excuses the app from taking it. */
  due: boolean;
}

/**
 * Watches every key press from now on, and says for each one whether the app owed the person an
 * answer: the record was on screen for the 350 ms of quiet, the press was not part of a burst, and
 * the bar did not say "Saving…" with one answer on its way and another one behind it, which is all
 * that may be unsaved. It reads the page's own clock, so a slow machine changes what is due and
 * never what is right.
 */
export async function watchPresses(page: Page): Promise<() => Promise<AnswerPress[]>> {
  await page.evaluate(() => {
    const seen: Array<{ title: string; due: boolean }> = [];
    (window as unknown as { presses: typeof seen }).presses = seen;
    let title = "";
    let shownAt = 0;
    let pressedAt = -Infinity;
    // Records left behind, each by its answer, and answers sent: the difference waits its turn.
    let left = 0;
    let sent = 0;
    const look = () => {
      const now = document.querySelector("article :is(h1, h2, h3)")?.textContent ?? "";
      if (now === title) return;
      if (title) left += 1;
      title = now;
      shownAt = performance.now();
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    const send = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method === "POST" && /\/decisions$/.test(String(input))) sent += 1;
      return send(input, init);
    };
    window.addEventListener(
      "keydown",
      () => {
        const now = performance.now();
        const isFull = left > sent && document.body.innerText.includes("Saving…");
        seen.push({ title, due: title !== "" && now - shownAt >= 350 && now - pressedAt >= 250 && !isFull });
        pressedAt = now;
      },
      true,
    );
  });
  return () => page.evaluate(() => (window as unknown as { presses: AnswerPress[] }).presses);
}

/** Titles with no word in common: a worker's duplicate check must find nothing in them. */
const TITLES = [
  "Aspirin after myocardial infarction",
  "Breathing exercises for childhood asthma",
  "Cataract surgery waiting times",
  "Dental sealants among schoolchildren",
  "Early mobilisation following stroke",
  "Folic acid and neural tube defects",
  "Gait training in Parkinson disease",
  "Hand hygiene on intensive care wards",
  "Insulin pumps for adolescents",
  "Joint replacement outcomes in octogenarians",
  "Kangaroo care of preterm infants",
  "Light therapy against winter depression",
  "Mosquito nets in rural Tanzania",
  "Nicotine patches during pregnancy",
  "Oral rehydration for cholera",
  "Peanut allergy desensitisation",
  "Quality of life with ostomy bags",
  "Rabies vaccination of travellers",
  "Shingles pain and capsaicin",
  "Tonsillectomy as day surgery",
  "Ultrasound guided nerve blocks",
  "Varicose veins laser ablation",
  "Wound dressings containing honey",
  "Xerostomia relief using pilocarpine",
] as const;

/** A project of its own with that many records and no set-up; the page ends on its first view. */
export async function projectToScreen(page: Page, label: string, records: number): Promise<string> {
  const projectId = await createProject(page, uniqueName(label));
  await adminInsert(
    "articles",
    TITLES.slice(0, records).map((title, index) => ({
      project_id: projectId,
      title,
      // Longer than a line of the reading screen, whatever its width.
      abstract: `${title}. We followed 412 people at eleven sites for two years and compared usual care with a programme led by nurses. The primary outcome was measured by assessors who did not know the group. Attendance was high, few people withdrew, and the difference between groups was small but consistent across sites.`,
      publication_year: 2010 + index,
    })),
  );
  return projectId;
}

/** The list of title and abstract. */
export async function openTitleList(page: Page, projectId: string): Promise<void> {
  await page.goto(`${screeningUrl(projectId)}&screeningTab=title_abstract`);
  // The section's first load, on a cold dev server.
  await expect(headline(page)).toBeVisible({ timeout: 30_000 });
}

/** A phase's records, in the order the queue asks for them. */
export async function recordsOf(token: string, projectId: string, phase: "title_abstract" | "full_text") {
  const { rows } = await apiGet<RecordsResponse>(`/projects/${projectId}/screening/records?phase=${phase}`, token);
  return [...rows].sort((a, b) => a.queue_rank - b.queue_rank);
}

/** The titles of the title/abstract queue, in its order. */
export async function queueOf(token: string, projectId: string): Promise<string[]> {
  return (await recordsOf(token, projectId, "title_abstract")).map((row) => row.title);
}

interface StoredAnswer extends Record<string, unknown> {
  assignment_id: string;
  decision: string;
  exclusion_reason: string | null;
  withdraws_id: string | null;
}

/** Every answer row of the project, or of one phase, oldest first; one that takes another back names it. */
export async function storedAnswers(projectId: string, phase?: "title_abstract" | "full_text"): Promise<StoredAnswer[]> {
  const ofPhase = phase ? `&screening_assignments.phase=eq.${phase}` : "";
  return adminSelect<StoredAnswer>(
    "screening_decisions",
    `select=assignment_id,decision,exclusion_reason,withdraws_id,screening_assignments!inner(project_id,phase)&screening_assignments.project_id=eq.${projectId}${ofPhase}&order=created_at`,
  );
}
