/**
 * The Protocol page in a real browser: from a question to a saved protocol by keyboard, two windows
 * and the clash, restore, the leave guard, old links, a phone, and axe in both themes. Every test
 * makes its own project through "New Project" and deletes it at the end.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { loginViaUi, loginViaUiAs } from "../_fixtures/auth";
import { loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { adminDelete, adminInsert } from "../_fixtures/supabase-admin";

const QUESTION = "In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** One project per test, owned by the E2E owner, removed in `finally`. */
async function createProject(page: Page, label: string): Promise<string> {
  await page.getByRole("button", { name: "New Project" }).first().click();
  await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(`E2E protocol ${label} ${Date.now()}`);
  await page.getByRole("button", { name: "Create Project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  return /\/projects\/([0-9a-f-]{36})$/.exec(page.url())![1];
}

async function dropProject(projectId: string | undefined): Promise<void> {
  if (projectId) await adminDelete("projects", `id=eq.${projectId}`).catch(() => undefined);
}

async function openProtocol(page: Page): Promise<void> {
  await expect(page.getByTestId("app-shell").getByRole("button", { name: "Protocol", exact: true })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/tab=protocol/);
}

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

/** A second window of the same person, signed in on the same project's protocol. */
async function secondWindow(browser: Browser, projectId: string, email = OWNER_EMAIL): Promise<Page> {
  const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl });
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

/** Colours fade between themes (transition-colors): scan the settled ones. */
async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await page.waitForTimeout(600);
}

/** Nothing scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(widths.scroll, `${where}: the page is wider than the screen`).toBeLessThanOrEqual(widths.inner);
}

/**
 * Every visible button's hit box, the transparent `::after` box of ui/touch.ts included, is 44px
 * both ways. Returns the ones that fall short, by name.
 */
async function smallTargets(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((root) => {
    const small: string[] = [];
    for (const element of document.querySelectorAll(`${root} button, ${root} [role="button"], ${root} [role="menuitem"]`)) {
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
  }, scope);
}

test.describe("Protocol page", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000 });

  test("from a question to a saved protocol, by keyboard alone", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, "keyboard");
    try {
      await openProtocol(page);
      await page.getByLabel("Your question or idea").focus();
      await page.keyboard.type(QUESTION);
      await page.keyboard.press("Tab"); // first example
      await page.keyboard.press("Tab"); // second example
      await page.keyboard.press("Tab"); // Fill it in myself
      await expect(page.getByRole("button", { name: "Fill it in myself" })).toBeFocused();
      await page.keyboard.press("Enter");

      const title = page.getByLabel("Title", { exact: true });
      await expect(title).toBeVisible();
      const left = page.getByRole("button", { name: /^\d+ left$/ });
      const before = Number(/\d+/.exec(await left.innerText())![0]);
      await title.focus();
      await page.keyboard.type("Machine learning for readmission");
      await expect(page.getByRole("button", { name: /^\d+ left$/ })).toHaveText(`${before - 1} left`);

      const saveButton = page.getByRole("button", { name: "Save", exact: true });
      await saveButton.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Save changes" });
      await dialog.getByLabel(/What changed\?/).focus();
      await page.keyboard.type("First title");
      await dialog.getByRole("button", { name: "Save", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();

      await expect(page.getByRole("button", { name: /^\d+ left$/ })).toHaveText(`${before - 1} left`);
      await expect(title).toHaveValue("Machine learning for readmission");

      await page.getByRole("button", { name: /^Versions/ }).first().click();
      const versions = page.getByRole("dialog", { name: "Versions" });
      const items = versions.getByRole("list", { name: "Versions" }).getByRole("listitem");
      await expect(items.first()).toContainText("Edited");
      await expect(items.last()).toContainText("Starting point");
    } finally {
      await dropProject(projectId);
    }
  });
  test("two windows: the clash names the field and the other edit survives", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "clash");
    const other = await secondWindow(browser, projectId);
    try {
      await expect(other.getByLabel("Title", { exact: true })).toHaveValue("Base title");
      // B types first, A saves the title meanwhile.
      await other.getByLabel("Title", { exact: true }).fill("B title");
      await other.getByLabel("Condition", { exact: true }).fill("B condition");
      await page.getByLabel("Title", { exact: true }).fill("A title");
      await save(page);

      await other.getByRole("button", { name: "Save", exact: true }).click();
      await other.getByRole("dialog", { name: "Save changes" }).getByRole("button", { name: "Save", exact: true }).click();
      const banner = other.getByRole("alert").filter({ hasText: "Someone else changed these fields" });
      await expect(banner).toContainText("Title");
      await expect(banner).not.toContainText("Condition");
      await banner.getByRole("button", { name: "Keep mine" }).click();
      await expect(banner).toBeHidden();

      await other.reload();
      await expect(other.getByLabel("Title", { exact: true })).toHaveValue("B title");
      await expect(other.getByLabel("Condition", { exact: true })).toHaveValue("B condition");
    } finally {
      await other.context().close();
      await dropProject(projectId);
    }
  });

  test("restore brings back an earlier text as a new version", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "restore");
    try {
      const title = page.getByLabel("Title", { exact: true });
      await title.fill("Second title");
      await save(page);

      await page.getByRole("button", { name: /^Versions/ }).first().click();
      const versions = page.getByRole("dialog", { name: "Versions" });
      const items = versions.getByRole("list", { name: "Versions" }).getByRole("listitem");
      await items.nth(1).getByRole("button").first().click();
      const restoreOpen = versions.getByRole("button", { name: /^Restore v\d+$/ });
      const label = await restoreOpen.innerText();
      const number = /\d+/.exec(label)![0];
      await restoreOpen.click();
      await page.getByRole("dialog", { name: `Restore v${number}` }).getByRole("button", { name: `Restore v${number}` }).click();

      await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Base title");
      await page.getByRole("button", { name: /^Versions/ }).first().click();
      await expect(items.first()).toContainText(`Restored from v${number}`);
    } finally {
      await dropProject(projectId);
    }
  });

  test("leaving with unsaved edits asks from the rail, the shortcut and a reload", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "leave");
    try {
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

      // And leaving for real, after confirming, loses the text.
      await shell.getByRole("button", { name: "Overview", exact: true }).click();
      await ask.getByRole("button", { name: "Leave without saving" }).click();
      await expect(page).toHaveURL(/tab=overview/);
    } finally {
      await dropProject(projectId);
    }
  });

  test("start-box text survives Overview, and signing out asks", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, "start text");
    try {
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
    } finally {
      await dropProject(projectId);
    }
  });

  test("a reviewer reads the page with no way to edit", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "reader");
    const reviewerId = await userIdOf(REVIEWER_B_EMAIL);
    await adminInsert("project_members", [{ project_id: projectId, user_id: reviewerId, role: "reviewer" }]);
    const reader = await secondWindow(browser, projectId, REVIEWER_B_EMAIL);
    try {
      await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
      const title = reader.getByLabel("Title", { exact: true });
      await expect(title).toHaveValue("Base title");
      await expect(title).toHaveAttribute("readonly", "");
      await title.focus();
      await reader.keyboard.type("nope");
      await expect(title).toHaveValue("Base title");
      await expect(reader.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      await expect(reader.getByRole("button", { name: /^Add to / })).toHaveCount(0);
      await expect(reader.getByRole("button", { name: /^Add (include|exclude) criterion$/ })).toHaveCount(0);
      for (const field of await reader.locator("main textarea, main input[type=text], main input:not([type])").all()) {
        if (await field.isVisible()) await expect(field).toHaveAttribute("readonly", "");
      }
      await reader.getByRole("button", { name: "More actions" }).click();
      await expect(reader.getByRole("menuitem", { name: "Copy for PROSPERO" })).toBeVisible();
      await expect(reader.getByRole("menuitem", { name: "Export .md" })).toBeVisible();
    } finally {
      await reader.context().close();
      await dropProject(projectId);
    }
  });

  test("old links land on their heading", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "links");
    try {
      for (const [section, heading] of [
        ["question", "Eligibility"],
        ["searches", "Searches"],
        ["methods", "Methods"],
        ["admin", "Registration"],
      ] as const) {
        await page.goto(`/projects/${projectId}?tab=protocol&section=${section}`);
        await expect(page.getByRole("heading", { name: heading, level: 2 })).toBeInViewport();
        await expect(page.getByRole("region", { name: heading })).toBeFocused();
      }
    } finally {
      await dropProject(projectId);
    }
  });
  test("a phone: one column, no sideways scroll, 44px targets", async ({ browser }) => {
    test.slow(); // four screens and two dialogs, each measured settled
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    let projectId: string | undefined;
    try {
      await loginViaUi(page);
      projectId = await createProject(page, "phone");
      await page.goto(`/projects/${projectId}?tab=protocol`);

      // The start box.
      await expect(page.getByLabel("Your question or idea")).toBeVisible();
      await expectNoSidewaysScroll(page, "start box");
      expect(await smallTargets(page, "main"), "start box targets").toEqual([]);

      // The document.
      await startDocument(page);
      await page.getByLabel("Title", { exact: true }).fill("Phone title");
      await expectNoSidewaysScroll(page, "document");
      expect(await smallTargets(page, "main"), "document targets").toEqual([]);

      // The bar: the total and Save stay, the rest sit in the menu.
      await expect(page.getByRole("button", { name: /^\d+ left$/ })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Versions/ })).toBeHidden();
      await page.getByRole("button", { name: "More actions" }).click();
      for (const name of ["Copy for PROSPERO", "Export .md", /^Versions/]) {
        await expect(page.getByRole("menuitem", { name })).toBeVisible();
      }
      await page.waitForTimeout(400); // the menu zooms in: measure it settled
      expect(await smallTargets(page, '[role="menu"]'), "menu targets").toEqual([]);
      await page.keyboard.press("Escape");

      // The save dialog, then the versions dialog.
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const saving = page.getByRole("dialog", { name: "Save changes" });
      await expect(saving).toBeVisible();
      await page.waitForTimeout(400);
      await expectNoSidewaysScroll(page, "save dialog");
      expect(await smallTargets(page, '[role="dialog"]'), "save dialog targets").toEqual([]);
      await saving.getByRole("button", { name: "Save", exact: true }).click();
      await expect(saving).toBeHidden();

      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: /^Versions/ }).click();
      const versions = page.getByRole("dialog", { name: "Versions" });
      await expect(versions.getByRole("list", { name: "Versions" })).toBeVisible();
      await page.waitForTimeout(400);
      await expectNoSidewaysScroll(page, "versions dialog");
      expect(await smallTargets(page, '[role="dialog"]'), "versions dialog targets").toEqual([]);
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
    } finally {
      await context.close();
      await dropProject(projectId);
    }
  });
  test("axe is clean in light and dark", async ({ page }) => {
    test.slow();
    await loginViaUi(page);
    const projectId = await createProject(page, "axe");
    /** The same state in both themes, back to light after. */
    const scanBoth = async (state: string) => {
      expect(await violations(page), `${state}, light`).toEqual([]);
      await setTheme(page, "dark");
      expect(await violations(page), `${state}, dark`).toEqual([]);
      await setTheme(page, "light");
    };
    try {
      await openProtocol(page);
      await expect(page.getByLabel("Your question or idea")).toBeVisible();
      await scanBoth("start box");

      await startDocument(page);
      await page.getByLabel("Title", { exact: true }).fill("Axe title");
      await scanBoth("document");

      await page.getByRole("button", { name: "Save", exact: true }).click();
      const saving = page.getByRole("dialog", { name: "Save changes" });
      await expect(saving).toBeVisible();
      await page.waitForTimeout(400);
      await scanBoth("save dialog");
      await saving.getByRole("button", { name: "Save", exact: true }).click();
      await expect(saving).toBeHidden();

      await page.getByRole("button", { name: /^Versions/ }).first().click();
      const versions = page.getByRole("dialog", { name: "Versions" });
      await expect(versions.getByRole("list", { name: "Versions" })).toBeVisible();
      await page.waitForTimeout(400);
      await scanBoth("versions dialog");
    } finally {
      await dropProject(projectId);
    }
  });
});
