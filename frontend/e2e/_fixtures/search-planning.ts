/** What the flows of the search planned in the protocol and run from Articles > Sources share. */
import { expect, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "./api";
import { PAGE, setTheme, violations } from "./draft-route";
import { createTraceId, loadE2EEnv } from "./env";
import type { Seat } from "./protocol-final";

type Strategy = components["schemas"]["StrategyRead"];

/** Words found nowhere else, so that a leak of them is told from the app's own text. */
export const CONCEPT = "Zebrafish monitoring";
export const TERM = "quokka telemetry";
export const SECOND = "Burrow depth";
export const SECOND_TERM = "wombat tunnel";
export const THIRD = "Pouch young";
export const THIRD_TERM = "bilby joey";
export const REVIEWER = "Philippa Quill";
export const NOTE = "Look at the spelling of the second name.";

const shell = (page: Page): Locator => page.getByTestId("app-shell");
/** An entry of the sidebar; a count of what is left may follow its name. */
export const entry = (page: Page, name: RegExp): Locator => shell(page).getByRole("complementary").getByRole("button", { name });
export const group = (page: Page, name: string): Locator => page.getByRole("group", { name, exact: true });
/** The header of the concept at this place, from 1: a button that opens and closes it. */
export const header = (page: Page, number: number): Locator => page.getByRole("button", { name: new RegExp(`^Concept ${number} `) });
export const termBox = (page: Page, name: string): Locator => group(page, name).getByRole("textbox", { name: "Add a term" });
export const options = (page: Page, term: string): Locator => page.getByRole("button", { name: `Options for ${term}`, exact: true });
export const saveToProtocol = (page: Page): Locator => page.getByRole("button", { name: "Save to protocol", exact: true });
export const total = (page: Page, count = "1,234"): Locator => page.getByText(new RegExp(`^${count} records on `));
export const line = (page: Page, text: string): Locator => page.getByText(text, { exact: true });
export const records = (page: Page): Locator => page.getByRole("region", { name: "Look at some records", exact: true });
export const press = (page: Page, name: string): Locator => records(page).getByRole("button", { name, exact: true });
/** The row of the record with this number; its accessible name goes on with the rest of the title, the journal and the year. */
export const row = (page: Page, n: number, order: "best" | "random"): Locator =>
  records(page).getByRole("button", { name: new RegExp(`^Record ${n}, ${order} order`) });
/** A view of the section that is open, in the top bar. */
export const view = (page: Page, name: string): Locator => page.locator("header").getByRole("tab", { name, exact: true });
export const databases = (page: Page): Locator => page.getByRole("region", { name: "Databases", exact: true });
/** The row of a source in Sources; the runs folded in it are items too. */
export const source = (page: Page, name: string): Locator =>
  databases(page).locator("> ul > li").filter({ has: page.getByText(name, { exact: true }) });
/** Sources read what the protocol and the list hold: its registers always have a row. */
export const expectSources = (page: Page): Promise<void> =>
  expect(page.getByRole("region", { name: "Registers", exact: true })).toBeVisible({ timeout: 30_000 });

/** What the person wrote in the strategy is in no address and in no storage of the browser. */
export async function expectNothingLeaked(page: Page): Promise<void> {
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]));
  for (const text of [CONCEPT, TERM, SECOND, SECOND_TERM, THIRD, THIRD_TERM, "numbat", "echidna", REVIEWER, NOTE]) {
    expect(decodeURIComponent(page.url().replaceAll("+", " ")).toLowerCase()).not.toContain(text.toLowerCase());
    expect(kept.toLowerCase()).not.toContain(text.toLowerCase());
  }
}

/** Nothing that axe finds on the page, in either theme. */
export async function expectAccessible(page: Page, where: string): Promise<void> {
  for (const scheme of ["dark", "light"] as const) {
    await setTheme(page, scheme);
    expect(await violations(page, PAGE), `${where}, ${scheme}`).toEqual([]);
  }
}

/** The strategy as the server has it. */
export async function readStrategy({ page, token, projectId }: Seat): Promise<Strategy> {
  const response = await page.request.get(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/search-strategy`, {
    headers: authHeaders(token, createTraceId("e2e-search")),
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = (await response.json()) as { data: components["schemas"]["StrategyPageRead"] };
  expect(data.strategy).not.toBeNull();
  return data.strategy!;
}

/** A strategy saved through the real API, of one concept when none is given; `from` limits it to later dates. Then the page is loaded
 * again: its first read may have left before the save, and would answer that there is no strategy. */
export async function saveStrategy(
  { page, token, projectId }: Seat,
  from: string | null = null,
  concepts: [name: string, terms: string[]][] = [[CONCEPT, [TERM]]],
): Promise<Strategy> {
  const response = await page.request.put(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/search-strategy`, {
    headers: authHeaders(token, createTraceId("e2e-search")),
    data: {
      row_version: null,
      document: {
        version: 1,
        mode: "blocks",
        concepts: concepts.map(([name, terms]) => ({
          id: crypto.randomUUID(),
          name,
          element: null,
          terms: terms.map((text) => ({ kind: "word", text })),
        })),
        limits: { dates: from && { from_date: from, to_date: null, reason: "The device was new then." } },
        known_articles: [],
        reused: [],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = (await response.json()) as { data: Strategy };
  await page.reload();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible({ timeout: 30_000 });
  return data;
}

/** Two searches of Embase that brought no record, logged through the real API. */
export async function logTwoEmbase({ page, token, projectId }: Seat): Promise<void> {
  for (const searched_on of ["2026-01-10", "2026-02-10"]) {
    const response = await page.request.post(`${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/searches`, {
      headers: authHeaders(token, createTraceId("e2e-search")),
      data: { source: "embase", searched_on, reported_count: 0 },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}
