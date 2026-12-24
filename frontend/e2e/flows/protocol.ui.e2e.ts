/**
 * The Protocol page in a real browser: from a question to a saved protocol by keyboard, two windows
 * and the clash, restore, the leave guard, old links, a phone, and axe in both themes. Every test
 * makes its own project through "New Project"; a project is registered for deletion the moment it
 * exists, so a case that fails half way leaves nothing behind.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { loginViaUi, loginViaUiAs } from "../_fixtures/auth";
import { loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { adminDelete, adminInsert } from "../_fixtures/supabase-admin";

const QUESTION = "In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** What this test made, removed after it whatever way it ended (tests of one worker run in turn). */
const made = { names: new Set<string>(), ids: new Set<string>(), windows: new Set<BrowserContext>() };

test.afterEach(async () => {
  for (const context of made.windows) await context.close().catch(() => undefined);
  for (const id of made.ids) await adminDelete("projects", `id=eq.${id}`).catch(() => undefined);
  // A case that failed between "Create Project" and the address changing knows the name only.
  for (const name of made.names) await adminDelete("projects", `name=eq.${encodeURIComponent(name)}`).catch(() => undefined);
  made.windows.clear();
  made.ids.clear();
  made.names.clear();
});

async function createProject(page: Page, label: string): Promise<string> {
  const name = `E2E protocol ${label} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  made.names.add(name);
  await page.getByRole("button", { name: "New Project" }).first().click();
  await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(name);
  await page.getByRole("button", { name: "Create Project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  const projectId = /\/projects\/([0-9a-f-]{36})$/.exec(page.url())![1];
  made.ids.add(projectId);
  return projectId;
}

async function openProtocol(page: Page): Promise<void> {
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByTestId("app-shell").getByRole("button", { name: /^Research question/ })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/tab=protocol/);
}

/** Press Tab (or Shift+Tab) until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

/** The notice of a clash: a group named by its lead line. */
const clashNotice = (page: Page): Locator => page.getByRole("group", { name: /^Someone else changed these fields/ });

/** Start box to a document, the question in the review question. */
async function startDocument(page: Page, question = QUESTION): Promise<void> {
  await page.getByLabel("Your question or idea").fill(question);
  await page.getByRole("button", { name: "Fill it in myself" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
}

async function save(page: Page, note?: string): Promise<void> {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save changes" });
  if (note) await dialog.getByLabel(/What changed\?/).fill(note);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function userIdOf(email: string): Promise<string> {
  const env = loadE2EEnv();
  const response = await fetch(`${env.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: env.supabaseAnonKey!, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: FIXTURE_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login(${email}) failed: ${response.status}`);
  return ((await response.json()) as { user: { id: string } }).user.id;
}

/** A fresh window of a person, signed in on the project's protocol: a new context, nothing shared. */
async function freshWindow(browser: Browser, projectId: string, email = OWNER_EMAIL): Promise<Page> {
  const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl });
  made.windows.add(context);
  const page = await context.newPage();
  await loginViaUiAs(page, email, FIXTURE_PASSWORD);
  await page.goto(`/projects/${projectId}?tab=protocol`);
  return page;
}

/** A project with a started, saved protocol: the title is saved as "Base title". */
async function savedProtocol(page: Page, label: string): Promise<string> {
  const projectId = await createProject(page, label);
  await openProtocol(page);
  await startDocument(page);
  await page.getByLabel("Title", { exact: true }).fill("Base title");
  await save(page);
  return projectId;
}

/**
 * What axe finds on the page's own surface, as readable lines: the document, the bar above it and
 * any open dialog. The project rail around them is the shell's, not this page's.
 */
async function violations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page })
    .include("main")
    .include("header")
    .include('[role="dialog"]')
    .withTags(AXE_TAGS)
    .analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

/** Nothing is moving or fading: menus zoom in and colours fade between themes (transition-colors). */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
}

async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}

/** Nothing scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(widths.scroll, `${where}: the page is wider than the screen`).toBeLessThanOrEqual(widths.inner);
}

/**
 * Every visible button's hit box under these roots, the transparent `::after` box of ui/touch.ts
 * included, is 44px both ways. Returns the ones that fall short, by name.
 */
async function smallTargets(page: Page, roots: string[]): Promise<string[]> {
  return page.evaluate((scopes) => {
    const small: string[] = [];
    const selector = scopes.flatMap((root) => [`${root} button`, `${root} [role="button"]`, `${root} [role="menuitem"]`]).join(",");
    for (const element of document.querySelectorAll(selector)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(element).visibility === "hidden") continue;
      const after = getComputedStyle(element, "::after");
      const grown = after.position === "absolute";
      const width = Math.max(box.width, grown ? parseFloat(after.width) || 0 : 0);
      const height = Math.max(box.height, grown ? parseFloat(after.height) || 0 : 0);
      if (width < 43.5 || height < 43.5) {
        const name = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 40);
        small.push(`${name || element.tagName} ${Math.round(width)}x${Math.round(height)}`);
      }
    }
    return small;
  }, roots);
}

/** Versions is a button on a wide bar only; on this window it is an item of More actions. */
async function openVersions(page: Page): Promise<void> {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /^Versions/ }).click();
}

test.describe("Protocol page", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });
  // CI runners differ in speed by half; ten page loads in one test do not fit 30 s on a slow one.
  test.beforeEach(() => test.slow());

  test("from a question to a saved protocol, by keyboard alone", async ({ page }) => {
    await loginViaUi(page);
    await createProject(page, "keyboard");
    await openProtocol(page);
    await tabTo(page, page.getByLabel("Your question or idea"));
    await page.keyboard.type(QUESTION);
    const fill = page.getByRole("button", { name: "Fill it in myself" });
    await tabTo(page, fill);
    await page.keyboard.press("Enter");

    const title = page.getByLabel("Title", { exact: true });
    await expect(title).toBeVisible();
    const left = page.getByRole("button", { name: /^\d+ left$/ });
    const before = Number(/\d+/.exec(await left.innerText())![0]);
    // "Fill it in myself" puts the cursor in the review question; the title is the field above it.
    await expect(page.getByLabel("Review question", { exact: true })).toBeFocused();
    await tabTo(page, title, "Shift+Tab");
    await page.keyboard.type("Machine learning for readmission");
    await expect(page.getByRole("button", { name: /^\d+ left$/ })).toHaveText(`${before - 1} left`);

    // The bar comes before the page in reading order: Save is reached backwards.
    await tabTo(page, page.getByRole("button", { name: "Save", exact: true }), "Shift+Tab");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Save changes" });
    await tabTo(page, dialog.getByLabel(/What changed\?/));
    await page.keyboard.type("First title");
    await tabTo(page, dialog.getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("button", { name: /^\d+ left$/ })).toHaveText(`${before - 1} left`);
    await expect(title).toHaveValue("Machine learning for readmission");

    await openVersions(page);
    const versions = page.getByRole("dialog", { name: "Versions" });
    const items = versions.getByRole("list", { name: "Versions" }).getByRole("listitem");
    await expect(items.first()).toContainText("Edited");
    await expect(items.last()).toContainText("Starting point");
  });

  test("two windows: the clash names the field and the other edit survives", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "clash");
    const other = await freshWindow(browser, projectId);
    await expect(other.getByLabel("Title", { exact: true })).toHaveValue("Base title");
    // B types first, A saves the title meanwhile.
    await other.getByLabel("Title", { exact: true }).fill("B title");
    await other.getByLabel("Condition", { exact: true }).fill("B condition");
    await page.getByLabel("Title", { exact: true }).fill("A title");
    await save(page);

    await other.getByRole("button", { name: "Save", exact: true }).click();
    await other.getByRole("dialog", { name: "Save changes" }).getByRole("button", { name: "Save", exact: true }).click();
    const banner = clashNotice(other);
    await expect(banner).toContainText("Title");
    await expect(banner).not.toContainText("Condition");
    // Both texts, named, and what each button does; Save says why it is off.
    const field = banner.getByRole("list", { name: "Fields that changed under you" }).getByRole("listitem");
    await expect(field).toContainText("Theirs");
    await expect(field).toContainText("A title");
    await expect(field).toContainText("Yours");
    await expect(field).toContainText("B title");
    await expect(banner).toContainText("Load latest uses their text in these fields. Keep mine saves yours over it.");
    await expect(other.getByRole("button", { name: "Save", exact: true })).toHaveAccessibleDescription(/Save is off until you choose/);
    await banner.getByRole("button", { name: "Keep mine" }).click();
    await expect(banner).toBeHidden();

    // What is stored, read by a window that has seen none of it.
    const reader = await freshWindow(browser, projectId);
    await expect(reader.getByLabel("Title", { exact: true })).toHaveValue("B title");
    await expect(reader.getByLabel("Condition", { exact: true })).toHaveValue("B condition");
  });

  test("two windows clash on a list: the notice says in words what each side has", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "clash list");
    const add = async (window: Page, text: string) => {
      await window.getByRole("button", { name: "Add include criterion for Population" }).click();
      await window.keyboard.type(text);
      await window.keyboard.press("Enter");
    };
    await add(page, "Adults");
    await save(page);
    const other = await freshWindow(browser, projectId);
    await expect(other.getByLabel("Population: Include 1")).toHaveValue("Adults");
    await add(other, "Outpatients");
    await add(page, "Inpatients");
    await save(page);

    await save(other);
    const notice = clashNotice(other);
    await expect(notice.getByRole("group", { name: "Theirs" })).toHaveText("TheirsInpatients");
    await expect(notice.getByRole("group", { name: "Yours" })).toHaveText("YoursOutpatients");
    await expect(notice).toContainText("In both lists: 1");
    expect(await notice.innerText()).not.toMatch(/[[\]"{}]/);
    expect(await violations(other), "clash notice").toEqual([]);
    await notice.getByRole("button", { name: "Load latest" }).click();
    await expect(notice).toBeHidden();
    await expect(other.getByLabel("Population: Include 2")).toHaveValue("Inpatients");
    await expect(other.getByLabel("Population: Include 3")).toHaveCount(0);
  });

  test("a half-typed criterion and a half-typed keyword are asked about, and saved from the keyboard", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "half typed");
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    const saveButton = page.getByRole("button", { name: "Save", exact: true });
    /** The settings shortcut asks; "Keep editing" gives the field back with its text, ready to go on. */
    const survivesTheShortcut = async (field: Locator, text: string) => {
      await expect(saveButton).toBeVisible();
      await page.keyboard.press("Control+Comma");
      await expect(ask).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(ask).toBeHidden();
      await expect(page).toHaveURL(/tab=protocol/);
      await expect(field).toBeFocused();
      await page.keyboard.type(" more");
      await expect(field).toHaveValue(`${text} more`);
    };
    const saveByKeyboard = async () => {
      await tabTo(page, saveButton, "Shift+Tab");
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Save changes" });
      await tabTo(page, dialog.getByRole("button", { name: "Save", exact: true }));
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
    };

    await expect(saveButton).toHaveCount(0);
    await page.getByRole("button", { name: "Add include criterion for Population" }).click();
    await page.keyboard.type("Adults over 18");
    await survivesTheShortcut(page.getByLabel("Population: Include", { exact: true }), "Adults over 18");
    await saveByKeyboard();

    const keywords = page.getByLabel("Keywords", { exact: true });
    await keywords.click();
    await page.keyboard.type("heart");
    await survivesTheShortcut(keywords, "heart");
    await saveByKeyboard();

    const reader = await freshWindow(browser, projectId);
    await expect(reader.getByLabel("Population: Include 1")).toHaveValue("Adults over 18 more");
    await expect(reader.getByRole("listitem").filter({ hasText: "heart more" })).toBeVisible();
  });

  test("restore brings back an earlier text as a new version", async ({ page }) => {
    await loginViaUi(page);
    await savedProtocol(page, "restore");
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("Second title");
    await save(page);

    await openVersions(page);
    const versions = page.getByRole("dialog", { name: "Versions" });
    const items = versions.getByRole("list", { name: "Versions" }).getByRole("listitem");
    await items.nth(1).getByRole("button").first().click();
    const restoreOpen = versions.getByRole("button", { name: /^Restore v\d+$/ });
    const number = /\d+/.exec(await restoreOpen.innerText())![0];
    await restoreOpen.click();
    await page.getByRole("dialog", { name: `Restore v${number}` }).getByRole("button", { name: `Restore v${number}` }).click();

    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Base title");
    await openVersions(page);
    await expect(items.first()).toContainText(`Restored from v${number}`);
  });

  test("leaving with unsaved edits asks from the rail, the shortcut and a reload", async ({ page }) => {
    await loginViaUi(page);
    await savedProtocol(page, "leave");
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("Unsaved title");
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    const shell = page.getByTestId("app-shell");

    await shell.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(ask).toBeHidden();
    await expect(page).toHaveURL(/tab=protocol/);
    await expect(title).toHaveValue("Unsaved title");

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("g");
    await page.keyboard.press("o");
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/tab=protocol/);
    await expect(title).toHaveValue("Unsaved title");

    // The browser's own question before a reload; this window answers it by staying.
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push(dialog.type());
      void dialog.dismiss();
    });
    void page.evaluate(() => location.reload());
    await expect.poll(() => seen).toContain("beforeunload");
    await expect(title).toHaveValue("Unsaved title");

    // Leaving for real, after confirming, loses the edit: the page comes back with what is stored.
    await shell.getByRole("button", { name: "Overview", exact: true }).click();
    await ask.getByRole("button", { name: "Leave without saving" }).click();
    await expect(page).toHaveURL(/tab=overview/);
    await openProtocol(page);
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Base title");
  });

  test("start-box text survives Overview, and signing out asks", async ({ page }) => {
    await loginViaUi(page);
    await createProject(page, "start text");
    await openProtocol(page);
    await page.getByLabel("Your question or idea").fill(QUESTION);
    const shell = page.getByTestId("app-shell");
    // Moving inside the app keeps the text and asks nothing.
    await shell.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/tab=overview/);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    await shell.getByRole("button", { name: /E2E Owner/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(ask).toBeHidden();
    await expect(page).toHaveURL(/tab=overview/);

    await openProtocol(page);
    await expect(page.getByLabel("Your question or idea")).toHaveValue(QUESTION);
  });

  test("start-box text is asked about on a full-screen run page too", async ({ page }) => {
    const env = loadE2EEnv();
    await loginViaUi(page);
    await createProject(page, "run page");
    await openProtocol(page);
    await page.getByLabel("Your question or idea").fill(QUESTION);

    // Inside the app, to a page with no shell around it: the text is kept, nothing is asked.
    const runPath = `/projects/${env.projectId}/extraction/${env.articleId}`;
    await page.evaluate((path) => {
      window.history.pushState({}, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, runPath);
    await expect(page).toHaveURL(new RegExp(`${runPath}$`));
    await expect(page.getByTestId("app-shell")).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    // The desktop-Chrome profile reports a non-Mac user agent, so the app's "mod" is Control here.
    await page.keyboard.press("Control+Shift+Q");
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("The text you typed for a new project or protocol is not saved and will be lost.");
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(ask).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${runPath}$`));
  });

  test("a reviewer reads the page with no way to edit", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "reader");
    const reviewerId = await userIdOf(REVIEWER_B_EMAIL);
    await adminInsert("project_members", [{ project_id: projectId, user_id: reviewerId, role: "reviewer" }]);
    const reader = await freshWindow(browser, projectId, REVIEWER_B_EMAIL);
    await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
    const title = reader.getByLabel("Title", { exact: true });
    await expect(title).toHaveValue("Base title");
    await expect(title).toHaveAttribute("readonly", "");
    await title.focus();
    await reader.keyboard.type("nope");
    await expect(title).toHaveValue("Base title");
    await expect(reader.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await expect(reader.getByRole("button", { name: /^Add to / })).toHaveCount(0);
    await expect(reader.getByRole("button", { name: /^(Include|Exclude)$/ })).toHaveCount(0);
    for (const field of await reader.locator("main textarea, main input[type=text], main input:not([type])").all()) {
      if (await field.isVisible()) await expect(field).toHaveAttribute("readonly", "");
    }
    await reader.getByRole("button", { name: "More actions" }).click();
    await expect(reader.getByRole("menuitem", { name: "Copy for PROSPERO" })).toBeVisible();
    await expect(reader.getByRole("menuitem", { name: "Export .md" })).toBeVisible();
  });

  test("old links land on their heading", async ({ page }) => {
    // Short enough that every heading but the first starts below the fold.
    await page.setViewportSize({ width: 1280, height: 560 });
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "links");
    await page.goto(`/projects/${projectId}?tab=protocol`);
    await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
    for (const [section, heading] of [
      ["question", "Eligibility"],
      ["searches", "Searches"],
      ["methods", "Methods"],
      ["admin", "Registration"],
    ] as const) {
      const title = page.getByRole("heading", { name: heading, level: 2 });
      // Without the link the heading is below the fold; with it, it is brought up and focused.
      await page.goto(`/projects/${projectId}?tab=protocol`);
      await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
      await expect(title).not.toBeInViewport();
      await page.goto(`/projects/${projectId}?tab=protocol&section=${section}`);
      await expect(title).toBeInViewport();
      await expect(page.getByRole("region", { name: heading })).toBeFocused();
    }
  });

  test("a phone: one column, no sideways scroll, 44px targets", async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    made.windows.add(context);
    const page = await context.newPage();
    await loginViaUi(page);
    const projectId = await createProject(page, "phone");
    await page.goto(`/projects/${projectId}?tab=protocol`);
    const surface = ["main", "header"];

    // The start box.
    await expect(page.getByLabel("Your question or idea")).toBeVisible();
    await expectNoSidewaysScroll(page, "start box");
    expect(await smallTargets(page, surface), "start box targets").toEqual([]);

    // The document.
    await startDocument(page);
    await page.getByLabel("Title", { exact: true }).fill("Phone title");
    await expectNoSidewaysScroll(page, "document");
    expect(await smallTargets(page, surface), "document targets").toEqual([]);

    // The bar: Save stays; below 400px the missing total is the first item of the menu, with the rest.
    await expect(page.getByRole("button", { name: /^\d+ left$/ })).toBeHidden();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Versions/ })).toBeHidden();
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem").first()).toHaveText(/^\d+ left$/);
    for (const name of ["Copy for PROSPERO", "Export .md", /^Versions/]) {
      await expect(page.getByRole("menuitem", { name })).toBeVisible();
    }
    await settled(page); // the menu zooms in: measure it settled
    expect(await smallTargets(page, ['[role="menu"]']), "menu targets").toEqual([]);
    await page.keyboard.press("Escape");

    // The save dialog, then the versions dialog.
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saving = page.getByRole("dialog", { name: "Save changes" });
    await expect(saving).toBeVisible();
    await settled(page);
    await expectNoSidewaysScroll(page, "save dialog");
    expect(await smallTargets(page, ['[role="dialog"]']), "save dialog targets").toEqual([]);
    await saving.getByRole("button", { name: "Save", exact: true }).click();
    await expect(saving).toBeHidden();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: /^Versions/ }).click();
    const versions = page.getByRole("dialog", { name: "Versions" });
    await expect(versions.getByRole("list", { name: "Versions" })).toBeVisible();
    await settled(page);
    await expectNoSidewaysScroll(page, "versions dialog");
    expect(await smallTargets(page, ['[role="dialog"]']), "versions dialog targets").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(versions).toBeHidden();

    // The drawer asks before leaving with unsaved edits.
    await page.getByLabel("Title", { exact: true }).fill("Phone title, edited");
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Overview", exact: true }).click();
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(ask).toBeHidden();
  });

  test("axe is clean in light and dark", async ({ page }) => {
    await loginViaUi(page);
    await createProject(page, "axe");
    /** The same state in both themes, back to light after. */
    const scanBoth = async (state: string) => {
      expect(await violations(page), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    };
    await openProtocol(page);
    await expect(page.getByLabel("Your question or idea")).toBeVisible();
    await scanBoth("start box");

    await startDocument(page);
    await page.getByLabel("Title", { exact: true }).fill("Axe title");
    await scanBoth("document");

    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saving = page.getByRole("dialog", { name: "Save changes" });
    await expect(saving).toBeVisible();
    await settled(page);
    await scanBoth("save dialog");
    await saving.getByRole("button", { name: "Save", exact: true }).click();
    await expect(saving).toBeHidden();

    await openVersions(page);
    const versions = page.getByRole("dialog", { name: "Versions" });
    await expect(versions.getByRole("list", { name: "Versions" })).toBeVisible();
    await settled(page);
    await scanBoth("versions dialog");
  });
});
