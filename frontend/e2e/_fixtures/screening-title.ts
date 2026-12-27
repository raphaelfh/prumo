/** What the tests of Title & abstract share: its home, Setup, the record, its answers and projects of their own. */
import { expect, type Locator, type Page, type Response } from "@playwright/test";

import { authHeaders } from "./api";
import { createTraceId, loadE2EEnv } from "./env";
import { createProject, uniqueName } from "./new-project";
import { apiGet, pastKeyGuard, type RecordsResponse } from "./screening-page";
import { adminInsert, adminSelect } from "./supabase-admin";

export const homeUrl = (projectId: string) => `/projects/${projectId}?tab=screening`;

/** The one large line of the home: "4 left", or what became of the records. */
export const headline = (page: Page): Locator => page.getByRole("heading", { level: 1 });
export const answers = (page: Page): Locator => page.getByRole("group", { name: "Your answer" });
export const setupButton = (page: Page): Locator =>
  page.locator("header").getByRole("button", { name: "Setup", exact: true });
export const panelView = (page: Page, name: string): Locator => page.getByRole("complementary", { name, exact: true });

/** The record's title, which has the focus when it opens. A list keeps no heading of that name. */
export const recordTitle = (page: Page, name: string | RegExp): Locator =>
  page.locator("article").getByRole("heading", { name, exact: true });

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

/** One person decides in both phases, through the API: the project has begun before the page opens. */
export async function onePersonDecides(token: string, projectId: string): Promise<void> {
  const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/screening/policy`, {
    method: "PUT",
    headers: authHeaders(token, createTraceId("e2e-screening-policy")),
    body: JSON.stringify({
      title_abstract: "one_person",
      full_text: "one_person",
      expected_title_abstract_id: null,
      expected_full_text_id: null,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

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

/** The record's text is on screen and may be answered: the bar stands before it, and takes no answer until then. */
export async function readyToAnswer(page: Page): Promise<void> {
  await expect(page.locator("article").getByRole("heading").first()).toBeVisible();
  await pastKeyGuard(page);
}

/** Press an answer key on the open record, and wait until the server has it. */
export async function answerWith(page: Page, key: "e" | "m" | "i"): Promise<void> {
  await readyToAnswer(page);
  const saved = answerSaved(page);
  await page.keyboard.press(key);
  expect((await saved).status()).toBe(200);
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
] as const;

/** A project of its own with that many records and no set-up; the page ends on its home. */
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

export async function openHome(page: Page, projectId: string): Promise<void> {
  await page.goto(homeUrl(projectId));
  // The section's first load, on a cold dev server.
  await expect(headline(page)).toBeVisible({ timeout: 30_000 });
}

/** The queue's titles, in the order it asks for them. */
export async function queueOf(token: string, projectId: string): Promise<string[]> {
  const { rows } = await apiGet<RecordsResponse>(`/projects/${projectId}/screening/records?phase=title_abstract`, token);
  return [...rows].sort((a, b) => a.queue_rank - b.queue_rank).map((row) => row.title);
}

interface StoredAnswer extends Record<string, unknown> {
  decision: string;
  withdraws_id: string | null;
}

/** Every answer row of the project, oldest first; one that takes another back names it. */
export async function storedAnswers(projectId: string): Promise<StoredAnswer[]> {
  return adminSelect<StoredAnswer>(
    "screening_decisions",
    `select=decision,withdraws_id,screening_assignments!inner(project_id)&screening_assignments.project_id=eq.${projectId}&order=created_at`,
  );
}
