/**
 * The AI match without an AI: a project whose manager agreed, and readings stored as the worker stores
 * them. The key is a stub of the test's own project, removed with it. No worker runs beside these tests
 * (as in CI), so the reading that the consent starts asks no model.
 */
import { createHash, randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";

import { authHeaders } from "./api";
import { createTraceId, loadE2EEnv } from "./env";
import { apiGet, type RecordsResponse } from "./screening-page";
import { projectToScreen, storedAnswers } from "./screening-title";
import { adminInsert, adminSelect, adminUpdate } from "./supabase-admin";

/** The first stands in every abstract of `projectToScreen`; the second it leaves open. */
export const AI_CRITERIA = { inclusion: ["Programme led by nurses", "Adults"], exclusion: ["Children only"] };
/** The words of the AI in every stored reading: where they are, a result was served. */
export const AI_WORDS = "Stored reading of the browser test.";
const QUOTE = "programme led by nurses";

type Verdict = "met" | "not_met" | "unclear" | "not_mentioned";

interface StoredReading {
  assignmentId: string;
  match: number;
  /** In the order of `AI_CRITERIA`. Left out: nothing speaks against the record. */
  verdicts?: [Verdict, Verdict, Verdict];
  /** What it suggests under AI first. Left out: it is unsure. */
  side?: "include" | "exclude" | "unsure";
}

async function send(token: string, method: "POST" | "PUT", path: string, body: unknown): Promise<Response> {
  const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1${path}`, {
    method,
    headers: authHeaders(token, createTraceId("e2e-screening-ai")),
    body: JSON.stringify(body),
  });
  expect(res.ok, `${method} ${path}: ${await res.clone().text()}`).toBe(true);
  return res;
}

/** A project of its own with criteria and a key, where nobody has let the AI read yet. */
export async function projectWithKey(page: Page, token: string, label: string, records: number): Promise<string> {
  const projectId = await projectToScreen(page, label, records);
  await adminUpdate("projects", `id=eq.${projectId}`, { eligibility_criteria: AI_CRITERIA });
  await send(token, "POST", `/projects/${projectId}/connections`, {
    provider: "openai",
    label: "E2E stub",
    api_key: "sk-e2e-stub",
  });
  return projectId;
}

interface PolicyRead {
  title_abstract: { id: string } | null;
  full_text: { id: string } | null;
}

/** Who decides, with the consent for the AI match, as Setup saves them. */
export async function aiReadsToo(token: string, projectId: string, who: "one_person" | "two_people"): Promise<void> {
  const { offer } = await apiGet<{ offer: unknown }>(
    `/projects/${projectId}/screening/ai/offer?phase=title_abstract`,
    token,
  );
  await saveChoice(token, projectId, who, { match: true, consent: offer });
}

/** Who decides, changed from elsewhere; what is stored about the AI stays when `ai` is left out. */
export async function saveChoice(
  token: string,
  projectId: string,
  who: "one_person" | "two_people",
  ai?: { match: boolean; consent?: unknown },
): Promise<void> {
  const now = await apiGet<PolicyRead>(`/projects/${projectId}/screening/policy`, token);
  await send(token, "PUT", `/projects/${projectId}/screening/policy`, {
    title_abstract: who,
    full_text: who,
    expected_title_abstract_id: now.title_abstract?.id ?? null,
    expected_full_text_id: now.full_text?.id ?? null,
    ...(ai ? { title_abstract_ai: ai } : {}),
  });
}

interface RunRow extends Record<string, unknown> {
  id: string;
  prompt: { criteria: { id: string; text: string }[] };
  assignment_ids: string[];
}

interface ArticleRow extends Record<string, unknown> {
  id: string;
  title: string;
  abstract: string;
  publication_year: number | null;
  language: string | null;
  article_type: string | null;
}

/** What `screening_ai_checks.input_hash` makes of a text shorter than its limits. */
const hashOf = ({ title, abstract, publication_year: year, language, article_type: type }: ArticleRow): string =>
  createHash("sha256")
    .update([title, abstract, year ?? "", language ?? "", type ?? ""].join("\x1f"))
    .digest("hex");

/** Stores readings in the run that the consent made. */
export async function storeReadings(token: string, projectId: string, readings: StoredReading[]): Promise<void> {
  const [run] = await adminSelect<RunRow>(
    "screening_ai_runs",
    `project_id=eq.${projectId}&select=id,prompt,assignment_ids&order=created_at.desc&limit=1`,
  );
  expect(run, "the consent started a reading").toBeTruthy();
  expect(run.prompt.criteria.map(({ text }) => text)).toEqual([...AI_CRITERIA.inclusion, ...AI_CRITERIA.exclusion]);
  const { rows } = await apiGet<RecordsResponse>(
    `/projects/${projectId}/screening/records?phase=title_abstract`,
    token,
  );
  const articles = await adminSelect<ArticleRow>(
    "articles",
    `project_id=eq.${projectId}&select=id,title,abstract,publication_year,language,article_type`,
  );
  await adminInsert(
    "screening_ai_suggestions",
    readings.map(({ assignmentId, match, verdicts = ["met", "unclear", "not_mentioned"], side = "unsure" }) => {
      expect(run.assignment_ids, "the run covers the record").toContain(assignmentId);
      const articleId = rows.find((row) => row.assignment_id === assignmentId)!.article_id;
      const article = articles.find(({ id }) => id === articleId)!;
      const start = article.abstract.indexOf(QUOTE);
      const quote = { source: "abstract", start, end: start + QUOTE.length, text: QUOTE };
      return {
        id: randomUUID(),
        run_id: run.id,
        assignment_id: assignmentId,
        outcome: "read",
        criteria: run.prompt.criteria.map(({ id }, index) => {
          const needsQuote = verdicts[index] === "met" || verdicts[index] === "not_met";
          return { id, verdict: verdicts[index], quotes: needsQuote ? [quote] : [], lost: false, said: null };
        }),
        reason: AI_WORDS,
        side,
        match,
        input_text: article.abstract,
        input_hash: hashOf(article),
        generation_snapshot: { provider: "openai", model: "stored" },
      };
    }),
  );
}

/**
 * What the server tells of a record when it is asked past the page, which does not ask while the choice
 * hides it: the match and the findings, without the id.
 */
export async function toldByServer(token: string, projectId: string, assignmentId: string): Promise<unknown[]> {
  const [{ assignment_id, ...result }] = await ask<{ assignment_id: string }[]>(
    token,
    `/projects/${projectId}/screening/ai/results`,
    { phase: "title_abstract", assignment_ids: [assignmentId] },
  );
  expect(assignment_id).toBe(assignmentId);
  return [result, await ask(token, `/screening/assignments/${assignmentId}/ai-findings`, { show_now: false })];
}

async function ask<T>(token: string, path: string, body: unknown): Promise<T> {
  return ((await (await send(token, "POST", path, body)).json()) as { data: T }).data;
}

/** The records an open random check still asks its reader for, in the order drawn. */
export async function drawOf(token: string, projectId: string): Promise<string[]> {
  return (await apiGet<{ next: string[] }>(`/projects/${projectId}/screening/ai/check`, token)).next;
}

/** Starts a random check, as Setup does. */
export async function startCheck(token: string, projectId: string): Promise<void> {
  await send(token, "POST", `/projects/${projectId}/screening/ai/check`, { phase: "title_abstract", action: "start" });
}

interface DrawnRow extends Record<string, unknown> {
  check_id: string;
  assignment_id: string;
  screening_ai_suggestions: { id: string; side: "include" | "exclude" } | null;
}

/**
 * What the worker does once a manager let the AI decide: a decision for each drawn record that nobody
 * answered, by the side of its stored reading; an exclusion names the first of `AI_CRITERIA`.
 */
export async function decideAsTheWorker(projectId: string): Promise<{ excluded: string[]; kept: string[] }> {
  const drawn = await adminSelect<DrawnRow>(
    "screening_ai_check_records",
    "select=check_id,assignment_id,screening_ai_suggestions(id,side),screening_ai_checks!inner(project_id,accepted_at)" +
      `&screening_ai_checks.project_id=eq.${projectId}&screening_ai_checks.accepted_at=not.is.null&handled_at=is.null`,
  );
  expect(drawn.length, "a manager accepted a check").toBeGreaterThan(0);
  const answered = new Set((await storedAnswers(projectId)).map((row) => row.assignment_id));
  const open = drawn.filter((row) => !answered.has(row.assignment_id));
  await adminInsert(
    "screening_ai_decisions",
    open.map(({ check_id, assignment_id, screening_ai_suggestions: reading }) => {
      const isOut = reading!.side === "exclude";
      return {
        id: randomUUID(),
        check_id,
        assignment_id,
        suggestion_id: reading!.id,
        decision: reading!.side,
        criterion: isOut ? AI_CRITERIA.inclusion[0] : null,
        quote: isOut ? QUOTE : null,
      };
    }),
  );
  const of = `check_id=eq.${drawn[0].check_id}&handled_at=is.null`;
  const now = new Date().toISOString();
  const passed = drawn.filter((row) => answered.has(row.assignment_id)).map((row) => row.assignment_id);
  await adminUpdate("screening_ai_check_records", `${of}&assignment_id=in.(${passed.join()})`, {
    handled_at: now,
    left_because: "answered",
  });
  await adminUpdate("screening_ai_check_records", of, { handled_at: now });
  const by = (side: string) =>
    open.filter((row) => row.screening_ai_suggestions!.side === side).map((row) => row.assignment_id);
  return { excluded: by("exclude"), kept: by("include") };
}

/** How many readings the project holds, whoever may see them. */
export async function storedReadings(projectId: string): Promise<number> {
  const rows = await adminSelect("screening_ai_suggestions", `select=id,screening_ai_runs!inner(project_id)&screening_ai_runs.project_id=eq.${projectId}`);
  return rows.length;
}

/** What the server stored as shown, oldest first. */
export async function viewsOf(projectId: string): Promise<{ person: string; assignment: string; what: string; showNow: boolean }[]> {
  const rows = await adminSelect<{ person_id: string; assignment_id: string; what: string; show_now: boolean }>(
    "screening_ai_views",
    `select=person_id,assignment_id,what,show_now,screening_assignments!inner(project_id)&screening_assignments.project_id=eq.${projectId}&order=first_seen_at`,
  );
  return rows.map((row) => ({ person: row.person_id, assignment: row.assignment_id, what: row.what, showNow: row.show_now }));
}

/**
 * The records the page asks AI results of from now on, and the replies of the server that held one. The
 * list for To resolve is asked for by every list of Screening: it names no record, and its reply counts as served.
 */
export function watchAi(page: Page) {
  const asked: string[] = [];
  const found: string[] = [];
  const bodies: Promise<void>[] = [];
  page.on("request", (request) => {
    if (/\/screening\/ai\/results$|\/ai-findings$/.test(request.url())) {
      asked.push(`${new URL(request.url()).pathname} ${request.postData() ?? ""}`);
    }
  });
  page.on("response", (response) => {
    if (!response.url().includes("/api/v1/")) return;
    bodies.push(
      response
        .text()
        .then((text) => {
          if (text.includes(AI_WORDS) || /"match":\s*\d/.test(text)) found.push(response.url());
        })
        // The page went on, and its body with it.
        .catch(() => undefined),
    );
  });
  return {
    asked,
    /** Once every body that has begun is read. */
    served: async () => {
      await Promise.all(bodies);
      return found;
    },
  };
}
