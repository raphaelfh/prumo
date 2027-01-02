/**
 * The starting texts for the methods and the planned use of AI in a real browser: by keyboard alone,
 * after the person's own text, the two-database shortcut, the export and an old tab's write, the page
 * against the previous API, a phone, and axe in both themes. Every test makes its own project. No
 * model runs.
 *
 * Runs in `local-ui`.
 */
// cspell:ignore PUBMED MEDLINE Embase
import { readFile } from "node:fs/promises";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";

import { protocolTexts } from "../../lib/copy/protocolTexts";
import type { components } from "../../types/api/schema";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { arrowDownTo } from "../_fixtures/keyboard";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { expectFitsPhone, settled } from "../_fixtures/phone";
import { saveOnPage } from "../_fixtures/protocol-final";

const PUBMED = "MEDLINE (via PubMed)";
const OWN_TEXT = "We screen in pairs where we can.";
const AI_USE = "A model will suggest screening decisions; two reviewers check each one.";
const REFUSED = "Nothing was added. At most 4000 characters.";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PAGE = ["main", "header"];
const MENU = ["[role='menu']"];
const TOAST = ["[data-sonner-toast]"];

test.afterEach(removeMade);

const documentUrl = (projectId: string) => `/projects/${projectId}?tab=protocol`;
const protocolApi = (projectId: string) => `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol`;

const field = (page: Page, label: string): Locator => page.getByLabel(label, { exact: true });
const typeField = (page: Page): Locator => page.getByRole("combobox", { name: "Review type" });
// A browser puts a space before the screen-reader-only part of the name; a DOM without layout does not.
const insertButton = (page: Page, label: string): Locator =>
  page.getByRole("button", { name: new RegExp(`^Insert a starting text ?: ${label}$`) });
const item = (page: Page, name: RegExp): Locator => page.getByRole("menuitem", { name });
/** The databases of the protocol. The usual ones offered under them are items of a list too, with nothing to remove. */
const databases = (page: Page): Locator =>
  page
    .getByRole("region", { name: "Searches", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "Remove", exact: true }) });

/** The document of a protocol nobody has written yet, opened by hand. */
async function openByHand(page: Page, projectId: string): Promise<void> {
  await page.goto(documentUrl(projectId));
  // A cold dev server compiles the project route on its first visit.
  await page.getByRole("button", { name: "Fill it in myself" }).click({ timeout: 30_000 });
  await expect(field(page, "Title")).toBeVisible();
}

/** Press Tab (or Shift+Tab) until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeEnabled();
  for (let presses = 0; presses < 120; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

/** What is selected in a text area: the blank that typing fills. */
const selected = (area: Locator): Promise<string> =>
  area.evaluate((element) => {
    const { value, selectionStart, selectionEnd } = element as HTMLTextAreaElement;
    return value.slice(selectionStart, selectionEnd);
  });

/**
 * Where the start of the selection is drawn, against what of its text area can be seen: its own
 * scroll and the window's. The text before it is laid out again in a box of the same width and type.
 */
const selectionInSight = (area: Locator): Promise<boolean> =>
  area.evaluate((element) => {
    const field = element as HTMLTextAreaElement;
    const style = getComputedStyle(field);
    const copy = document.createElement("div");
    for (const name of ["font", "letter-spacing", "line-height", "padding", "text-indent", "text-transform", "word-break", "overflow-wrap"]) {
      copy.style.setProperty(name, style.getPropertyValue(name));
    }
    Object.assign(copy.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", boxSizing: "border-box", width: `${field.clientWidth}px` });
    const mark = document.createElement("span");
    mark.textContent = field.value.slice(field.selectionStart, field.selectionEnd);
    copy.append(field.value.slice(0, field.selectionStart), mark);
    document.body.append(copy);
    const [top, height] = [mark.offsetTop, mark.offsetHeight];
    copy.remove();
    const box = field.getBoundingClientRect();
    const onScreen = box.top + field.clientTop + top - field.scrollTop;
    return top >= field.scrollTop && top + height <= field.scrollTop + field.clientHeight && onScreen >= 0 && onScreen + height <= window.innerHeight;
  });

/** The `fields` of every save the page sends from now on. */
function savesOf(page: Page): Record<string, Record<string, unknown>>[] {
  const saves: Record<string, Record<string, unknown>>[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH") saves.push((request.postDataJSON() as { fields: Record<string, Record<string, unknown>> }).fields);
  });
  return saves;
}

async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}

async function violations(page: Page, roots: string[]): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  for (const root of roots) builder = builder.include(root);
  const result = await builder.withTags(AXE_TAGS).analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

/**
 * The states this slice adds, each given to `look`: Methods and Searches of an intervention review,
 * and the menu open in Risk of bias and in Databases. Leaves every menu closed.
 */
async function textStates(page: Page, label: string, look: (state: string, roots: string[]) => Promise<void>): Promise<void> {
  const projectId = await createProject(page, uniqueName(label));
  await openByHand(page, projectId);
  await typeField(page).click();
  await page.getByRole("option", { name: "Interventions", exact: true }).click();
  await expect(insertButton(page, "Risk of bias")).toBeVisible();
  await expect(field(page, "Planned use of AI")).toBeVisible();
  await look("methods and searches", PAGE);

  for (const [name, option] of [
    ["Risk of bias", /^RoB 2/],
    ["Databases", /^Shortcut: two databases/],
  ] as const) {
    await insertButton(page, name).click();
    await expect(item(page, option)).toBeVisible();
    await look(`menu of ${name}`, MENU);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
}

test.describe("Starting texts", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });
  // Each case makes a project through the UI before it begins.
  test.beforeEach(() => test.slow());

  test("by keyboard alone: choose a type, insert a risk-of-bias text, fill its blank, save, reload", async ({ page }) => {
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts keyboard"));
    await page.goto(documentUrl(projectId));
    const fill = page.getByRole("button", { name: "Fill it in myself" });
    await expect(fill).toBeVisible({ timeout: 30_000 });
    await tabTo(page, fill);
    await page.keyboard.press("Enter");
    await expect(field(page, "Review question")).toBeFocused();

    // Before the type, the menu of Risk of bias has one entry, and it goes to the type.
    const insert = insertButton(page, "Risk of bias");
    await tabTo(page, insert);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem")).toHaveText([protocolTexts.chooseType]);
    await expect(page.getByRole("menuitem")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(typeField(page)).toBeFocused();

    await page.keyboard.press("Enter");
    await arrowDownTo(page, page.getByRole("option", { name: "Interventions", exact: true }));
    await page.keyboard.press("Enter");
    await expect(typeField(page)).toBeFocused();

    await tabTo(page, insert);
    await page.keyboard.press("Enter");
    await arrowDownTo(page, item(page, /^RoB 2/));
    await page.keyboard.press("Enter");
    const plan = field(page, "Risk of bias");
    await expect(plan).toBeFocused();
    await expect(plan).toHaveValue(protocolTexts.robRob2Text);
    expect(await selected(plan)).toBe("[outcomes]");
    await page.keyboard.type("mortality at 30 days");
    const filled = protocolTexts.robRob2Text.replace("[outcomes]", "mortality at 30 days");
    await expect(plan).toHaveValue(filled);

    await tabTo(page, page.getByRole("button", { name: "Save", exact: true }), "Shift+Tab");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Save changes" });
    await tabTo(page, dialog.getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(plan).toHaveValue(filled);
    const headers = authHeaders(token, createTraceId("e2e-texts"));
    const response = await page.request.get(`${protocolApi(projectId)}/versions`, { headers });
    expect(response.ok(), await response.text()).toBe(true);
    const items = (await response.json()).data.items as components["schemas"]["ProtocolVersionRead"][];
    expect(items.filter((version) => version.changed_fields.includes("protocol_metadata.rob_plan"))).toHaveLength(1);
  });

  test("a shortcut goes after the person's text, names its limit, and leaves screening as it is", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts shortcut"));
    await openByHand(page, projectId);
    const saves = savesOf(page);
    const plan = field(page, "Study selection");
    await plan.fill(OWN_TEXT);

    const writes: string[] = [];
    const note = (request: Request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    };
    page.on("request", note);
    await insertButton(page, "Study selection").click();
    await item(page, /^Shortcut: one reviewer after a shared sample$/).click();
    await expect(plan).toBeFocused();
    await expect(plan).toHaveValue(`${OWN_TEXT}\n\n${protocolTexts.selectShortText}`);
    await expect(plan).toHaveValue(/Limit: a single reviewer may miss eligible studies\.$/);
    expect(await selected(plan)).toBe("[agreement, for example 80%]");
    await settled(page);
    expect(writes).toEqual([]);
    page.off("request", note);

    await saveOnPage(page);
    expect(saves.length).toBeGreaterThan(0);
    for (const fields of saves) expect(Object.keys(fields)).toEqual(["protocol_metadata"]);
  });

  test("a text put after sixty lines of the person's own: the blank is in sight, in the field", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts long"));
    await openByHand(page, projectId);
    await typeField(page).click();
    await page.getByRole("option", { name: "Interventions", exact: true }).click();
    const plan = field(page, "Risk of bias");
    const own = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of my own.`).join("\n");
    await plan.fill(own);
    // Left at the top, as a person who has been reading it leaves it.
    await plan.evaluate((element) => {
      (element as HTMLTextAreaElement).setSelectionRange(0, 0);
      element.scrollTop = 0;
    });
    expect(await plan.evaluate((element) => element.scrollHeight > element.clientHeight), "the field scrolls").toBe(true);

    const insert = insertButton(page, "Risk of bias");
    await insert.click();
    await item(page, /^RoB 2/).click();
    await expect(plan).toHaveValue(`${own}\n\n${protocolTexts.robRob2Text}`);
    await settled(page);
    await expect(plan).toBeFocused();
    await expect(insert).not.toBeFocused();
    expect(await selected(plan)).toBe("[outcomes]");
    await expect.poll(() => selectionInSight(plan), { message: "the selected blank is in sight" }).toBe(true);
  });

  test("two databases: both fields, one save; Other sources is in view with its text", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts databases"));
    await openByHand(page, projectId);
    const saves = savesOf(page);
    const other = field(page, "Other sources");
    await expect(other).toHaveCount(0);

    await insertButton(page, "Databases").click();
    const shortcut = item(page, /^Shortcut: two databases/);
    await expect(shortcut).toContainText(protocolTexts.alsoOther);
    await shortcut.click();
    await expect(databases(page)).toHaveText([PUBMED, "Embase"]);
    await expect(other).toBeFocused();
    await expect(other).toBeInViewport();
    await expect(other).toHaveValue(protocolTexts.dbShortText);
    await expect(page.getByText(`Added to Databases: ${PUBMED}, Embase. Its limit is in Other sources.`)).toBeVisible();

    await saveOnPage(page);
    expect(saves).toEqual([{ protocol_metadata: { databases: [PUBMED, "Embase"], other_id_methods: protocolTexts.dbShortText } }]);
    await page.reload();
    // Only the search is planned, so the start box is still offered.
    await page.getByRole("button", { name: "Fill it in myself" }).click();
    await expect(databases(page)).toHaveText([PUBMED, "Embase"]);
    await expect(other).toHaveValue(protocolTexts.dbShortText);
  });

  test("planned use of AI is saved, exported, and kept by a page that does not know it", async ({ page }) => {
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts ai use"));
    await openByHand(page, projectId);
    await field(page, "Planned use of AI").fill(AI_USE);
    await saveOnPage(page);

    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export .md" }).click()]);
    expect(await readFile(await download.path(), "utf8")).toContain(`### Planned use of AI\n\n${AI_USE}`);

    // What an old tab sends: its own field, and nothing of the key it has never heard of.
    const headers = authHeaders(token, createTraceId("e2e-texts"));
    const read = await page.request.get(protocolApi(projectId), { headers });
    expect(read.ok(), await read.text()).toBe(true);
    const written = await page.request.patch(protocolApi(projectId), {
      headers,
      data: { base_version: (await read.json()).data.base_version, fields: { protocol_metadata: { funding: "CNPq" } } },
    });
    expect(written.ok(), await written.text()).toBe(true);

    await page.reload();
    await expect(field(page, "Funding")).toHaveValue("CNPq");
    await expect(field(page, "Planned use of AI")).toHaveValue(AI_USE);
  });

  test("against the previous API nothing new is offered, and saving works", async ({ page }) => {
    let answered = 0;
    await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/, async (route) => {
      if (!["GET", "PATCH"].includes(route.request().method())) return route.continue();
      const response = await route.fetch();
      const body = (await response.json()) as { data?: { document?: { protocol_metadata?: { planned_ai_use?: string } } } };
      delete body.data?.document?.protocol_metadata?.planned_ai_use;
      answered += 1;
      await route.fulfill({ response, json: body });
    });
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("texts previous"));
    await openByHand(page, projectId);

    const nothingNew = async () => {
      for (const label of ["Study selection", "Data extraction", "Risk of bias", "Synthesis", "Databases"]) {
        await expect(field(page, label)).toBeVisible();
      }
      await expect(page.getByRole("button", { name: /^Insert a starting text/ })).toHaveCount(0);
      await expect(field(page, "Planned use of AI")).toHaveCount(0);
    };
    await nothingNew();
    await field(page, "Title").fill("Saved by hand");
    await saveOnPage(page);
    await expect(page.getByText(/^Saved as v\d+$/)).toBeVisible();
    await page.reload();
    await expect(field(page, "Title")).toHaveValue("Saved by hand");
    await nothingNew();
    expect(answered).toBeGreaterThan(0);
  });

  test("a phone: no sideways scroll, 44px targets", async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    made.windows.add(context);
    const page = await context.newPage();
    await loginViaUi(page);
    await textStates(page, "texts phone", (state, roots) => expectFitsPhone(page, state, roots));
  });

  test("axe is clean in light and dark", async ({ page }) => {
    await loginViaUi(page);
    const look = async (state: string, roots: string[]) => {
      await settled(page);
      expect(await violations(page, roots), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page, roots), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    };
    await textStates(page, "texts axe", look);

    // A field too full to take a text: the refusal's toast.
    await field(page, "Study selection").fill("x".repeat(3900));
    await insertButton(page, "Study selection").click();
    await item(page, /^Two reviewers$/).click();
    const toast = page.locator(TOAST[0]).filter({ hasText: REFUSED });
    await expect(toast).toBeVisible();
    // Under the pointer it stays while both themes are read.
    await toast.hover();
    await look("refusal toast", TOAST);
  });
});
