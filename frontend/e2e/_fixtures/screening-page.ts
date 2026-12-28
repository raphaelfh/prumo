/** What the screening flow's tests share: the project's pages, its API and the keys of an answer. */
import { expect, type Page } from "@playwright/test";

import { authHeaders, parseEnvelope } from "./api";
import { createTraceId, loadE2EEnv } from "./env";
import { SCREENING_PROJECT_ID } from "./fixture-ids";

export const SCREENING_URL = `/projects/${SCREENING_PROJECT_ID}?tab=screening`;
export const DUPLICATES_URL = `${SCREENING_URL}&screeningTab=duplicates`;
export const PRISMA_URL = `/projects/${SCREENING_PROJECT_ID}?tab=prisma`;

export interface RecordsResponse {
  rows: Array<{ article_id: string; assignment_id: string; title: string; queue_rank: number; status: string }>;
}

export async function apiGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1${path}`, {
    headers: authHeaders(token, createTraceId("e2e-screening")),
  });
  const body = await parseEnvelope<T>(res);
  expect(res.status, JSON.stringify(body.error)).toBe(200);
  return body.data;
}

/** At full text an exclusion needs its main reason. */
export async function decideByApi(token: string, assignmentId: string, decision: "include" | "exclude", reason?: string) {
  const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1/screening/assignments/${assignmentId}/decisions`, {
    method: "POST",
    headers: authHeaders(token, createTraceId("e2e-screening-decide")),
    body: JSON.stringify({ decision, exclusion_reason: reason }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

/** The app ignores answer keys in the first 350 ms of a record; no page state says when that ends. */
export async function pastKeyGuard(page: Page) {
  await page.waitForTimeout(400);
}

export const groupHeading = (page: Page, n: number, of: number) =>
  page.getByRole("heading", { name: `Group ${n} of ${of}`, exact: true });

/** Wait for the next answer POST of the Duplicates screen. */
export function duplicatesSaved(page: Page) {
  return page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/duplicates/answers"));
}

export async function answerByKey(page: Page, key: "s" | "d") {
  await pastKeyGuard(page);
  const saved = duplicatesSaved(page);
  await page.keyboard.press(key);
  expect((await saved).status()).toBe(200);
}
