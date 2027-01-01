/**
 * A test's own project, made through "New Project" and removed after it, whatever way it ended.
 * Deletion is only ever by an id or a full name the test made.
 */
import { expect, type BrowserContext, type Page } from "@playwright/test";

import { adminDelete } from "./supabase-admin";

/** What this test made (tests of one worker run in turn). */
export const made = { names: new Set<string>(), ids: new Set<string>(), windows: new Set<BrowserContext>(), routed: new Set<Page>() };

/** For `test.afterEach`: lets go of the routed pages, closes the windows, then deletes by id, then by name (a case that failed before the address changed knows the name only). */
export async function removeMade(): Promise<void> {
  // A routed read still on its way when a case ends is not a failure of that case.
  for (const page of made.routed) await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
  made.routed.clear();
  for (const context of made.windows) await context.close().catch(() => undefined);
  for (const id of made.ids) await adminDelete("projects", `id=eq.${id}`).catch(() => undefined);
  for (const name of made.names) await adminDelete("projects", `name=eq.${encodeURIComponent(name)}`).catch(() => undefined);
  made.windows.clear();
  made.ids.clear();
  made.names.clear();
}

/** `E2E <label> <time>-<random>`: the only names these tests ever delete. */
export function uniqueName(label: string): string {
  return `E2E ${label} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

/** The id in the address, once it matches; noted for removal. */
async function landed(page: Page, address: RegExp): Promise<string> {
  await expect(page).toHaveURL(address);
  const projectId = address.exec(page.url())![1];
  made.ids.add(projectId);
  return projectId;
}

/** New Project -> I already have references -> name -> Create project. Lands on Articles; returns the id. */
export async function createProject(page: Page, name: string): Promise<string> {
  made.names.add(name);
  await page.getByRole("button", { name: "New Project" }).first().click();
  await page.getByRole("button", { name: "I already have references" }).click();
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Create project" }).click();
  return landed(page, /\/projects\/([0-9a-f-]{36})\?tab=articles$/);
}

/** The project an idea just made: waits for `/projects/<id>?tab=protocol`, notes the id for removal and returns it. */
export async function landedOnProtocol(page: Page): Promise<string> {
  return landed(page, /\/projects\/([0-9a-f-]{36})\?tab=protocol$/);
}
