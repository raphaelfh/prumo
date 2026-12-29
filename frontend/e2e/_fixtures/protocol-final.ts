/** The protocol page on the real API, for the flows: the final mark and the versions as stored, windows of other people, and Save. */
import { expect, type Browser, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "./api";
import { loginViaUi, loginViaUiAs } from "./auth";
import { type Fields, onlyThisMachine, saveFields } from "./draft-route";
import { createTraceId, loadE2EEnv } from "./env";
import { FIXTURE_PASSWORD, OWNER_EMAIL } from "./fixture-ids";
import { createProject, made, uniqueName } from "./new-project";
import { touchPage } from "./phone";
import { adminInsert } from "./supabase-admin";

type Read = components["schemas"]["ProtocolRead"];
type Versions = components["schemas"]["ProtocolVersionPage"];
type Version = components["schemas"]["ProtocolVersionDetail"];

/** A signed-in person's way to the real API, in one project. */
export interface Seat {
  page: Page;
  token: string;
  projectId: string;
}

async function call<T>({ page, token, projectId }: Seat, path: string, data?: unknown, method = data ? "POST" : "GET"): Promise<T> {
  const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/${path}`;
  const response = await page.request.fetch(url, { method, headers: authHeaders(token, createTraceId("e2e-final")), data });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return (await response.json()).data as T;
}

/** What is stored now, as the real API says it. */
export const stored = (seat: Seat): Promise<Read> => call<Read>(seat, "protocol");
export const storedVersions = (seat: Seat): Promise<Versions> => call<Versions>(seat, "protocol/versions?limit=50");
export const storedVersion = (seat: Seat, number: number): Promise<Version> => call<Version>(seat, `protocol/versions/${number}`);

/** A step on the marks through the real route, without the page. */
export async function mark(seat: Seat, kind: "final" | "amendment" | "withdrawn", reason: string | null = null): Promise<Read> {
  const { base_version, marks } = await stored(seat);
  return call<Read>(seat, "protocol/marks", { kind, base_version, last_mark: marks!.last, reason });
}

/** To the Search view by its entry in the sidebar, while that is shown: an address opened anew would drop the page's edits. */
export async function goToSearchView(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.getByTestId("app-shell").getByRole("complementary").getByRole("button", { name: /^Search/ }).click();
  await expect(page).toHaveURL(/protocolTab=search/);
  await expect(page.getByRole("heading", { name: "Build your PubMed search" })).toBeVisible();
}

/** The first choice of who decides: from here on, screening has begun. */
export async function beginScreening(seat: Seat): Promise<void> {
  const choice = { title_abstract: "one_person", full_text: "one_person", expected_title_abstract_id: null, expected_full_text_id: null };
  await call(seat, "screening/policy", choice, "PUT");
}

export async function openProtocolOf({ page, projectId }: Seat): Promise<void> {
  await page.goto(`/projects/${projectId}?tab=protocol`);
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** A project of the owner's with these fields saved, opened on its protocol. */
export async function savedProject(page: Page, label: string, fields: Fields): Promise<Seat> {
  await onlyThisMachine(page);
  const token = await loginViaUi(page);
  const projectId = await createProject(page, uniqueName(label));
  await saveFields(page, token, projectId, fields);
  const seat = { page, token, projectId };
  await openProtocolOf(seat);
  return seat;
}

/**
 * A new window on the project's protocol, nothing shared: its owner's, or another person's, who with
 * a `role` is a member from now on. A `browser` page of the test's own (a touch one) is used as is.
 */
export async function windowOf(at: Browser | Page, projectId: string, email = OWNER_EMAIL, role?: "manager" | "reviewer" | "viewer"): Promise<Seat> {
  let page: Page;
  if ("newContext" in at) {
    const context = await at.newContext({ baseURL: loadE2EEnv().frontendUrl });
    made.windows.add(context);
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
  } else page = at;
  await onlyThisMachine(page);
  const token = await loginViaUiAs(page, email, FIXTURE_PASSWORD);
  if (role) {
    const userId = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub as string;
    await adminInsert("project_members", [{ project_id: projectId, user_id: userId, role }]);
  }
  const seat = { page, token, projectId };
  await openProtocolOf(seat);
  return seat;
}

/** The owner on a touch window of this size, with a project of their own. */
export async function touchProject(browser: Browser, size: [width: number, height: number], label: string, fields: Fields): Promise<Seat> {
  return savedProject(await touchPage(browser, ...size), label, fields);
}

/** The bar's Save asks for a note; its dialog sends the save, which a clash may refuse. */
export async function sendSave(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save changes" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** The same, stored: nothing is left to save. */
export async function saveOnPage(page: Page): Promise<void> {
  await sendSave(page);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
}

export const more = (page: Page): Locator => page.getByRole("button", { name: "More actions" });

/** Chooses an action by its name where the bar draws it, else in More actions. */
export async function choose(page: Page, name: string): Promise<void> {
  // While a menu or a dialog closes, the bar is still hidden from roles, though it is painted.
  const button = page.locator("header").getByRole("button", { name, exact: true, includeHidden: true });
  if (await button.isVisible()) {
    await button.click();
    return;
  }
  await more(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
