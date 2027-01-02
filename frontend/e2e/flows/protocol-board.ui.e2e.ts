/**
 * The criteria board in a real browser: a criterion moved by mouse, by keyboard and by touch, two
 * windows that clash over a move, one form across the two views, the bar at phone and desktop widths,
 * the sidebar's contrast, a reader, and axe in both themes. Every test makes its own project through
 * "New Project"; a project is registered for deletion the moment it exists, so a case that fails half
 * way leaves nothing behind.
 *
 * Runs in `local-ui`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { loginViaUi } from "../_fixtures/auth";
import { loadE2EEnv } from "../_fixtures/env";
import { REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { arrowDownTo } from "../_fixtures/keyboard";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { saveOnPage, sendSave, windowOf } from "../_fixtures/protocol-final";
import { barFaults, setBarWidth, settled } from "../_fixtures/top-bar";

/** The default review type's name for the outcomes element. */
const OUTCOMES = "Outcome(s)";
const QUESTION = "In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const EXCLUSION_NOTICE = "Decisions already made keep the reason as it was worded.";

test.afterEach(removeMade);

const boardUrl = (projectId: string) => `/projects/${projectId}?tab=protocol&protocolTab=board`;
const documentUrl = (projectId: string) => `/projects/${projectId}?tab=protocol`;

const column = (page: Page, name: string): Locator => page.getByRole("region", { name, exact: true });
const criterion = (page: Page, name: string): Locator => page.getByRole("textbox", { name, exact: true });
const moveButton = (page: Page, name: string): Locator => page.getByRole("button", { name: `Move to… ${name}`, exact: true });
/** The sentence the toast says after a move: its one voice. */
const moved = (page: Page, text: string, to: string): Locator =>
  page.locator("[data-sonner-toast]").getByText(`Moved “${text}” to ${to}`, { exact: true });
const viewTab = (page: Page, name: "Document" | "Criteria board"): Locator => page.getByRole("tab", { name, exact: true });
const saveDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Save changes" });
const changeOf = (page: Page, field: string): Locator =>
  saveDialog(page).getByRole("listitem").filter({ has: page.getByText(field, { exact: true }) });

async function openSaveDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveDialog(page)).toBeVisible();
  return saveDialog(page);
}

/** Types one criterion into an add row, in the document or on the board (the buttons share a name). */
async function addCriterion(page: Page, side: "include" | "exclude", owner: string, text: string): Promise<void> {
  await page.getByRole("button", { name: `Add ${side} criterion for ${owner}` }).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  // Left empty, the row that stays open for the next one closes.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** A new project whose protocol is started and saved, with these criteria, read in the document. */
async function savedProtocol(
  page: Page,
  label: string,
  criteria: [side: "include" | "exclude", owner: string, text: string][] = [],
): Promise<string> {
  const projectId = await createProject(page, uniqueName(`board ${label}`));
  await page.goto(documentUrl(projectId));
  // A cold dev server compiles the project route on its first visit.
  await page.getByLabel("Your question or idea").fill(QUESTION, { timeout: 30_000 });
  await page.getByRole("button", { name: "Fill it in myself" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Base title");
  for (const [side, owner, text] of criteria) await addCriterion(page, side, owner, text);
  await saveOnPage(page);
  return projectId;
}

async function openBoard(page: Page, projectId: string): Promise<void> {
  await page.goto(boardUrl(projectId));
  // As `openProtocolOf`: a full load of a dev server that may be cold.
  await expect(column(page, "Population")).toBeVisible({ timeout: 30_000 });
}

/** A new window on the project's board: the owner's, or a reviewer's. */
async function boardWindow(browser: Browser, projectId: string, reviewer?: string): Promise<Page> {
  const { page } = await windowOf(browser, projectId, reviewer, reviewer ? "reviewer" : undefined);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openBoard(page, projectId);
  return page;
}

/** A signed-in phone: touch, so the pointer is coarse. */
async function phone(browser: Browser, width: number): Promise<Page> {
  const context = await browser.newContext({
    baseURL: loadE2EEnv().frontendUrl,
    viewport: { width, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  made.windows.add(context);
  const page = await context.newPage();
  await loginViaUi(page);
  return page;
}

/** Press Tab (or Shift+Tab) until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 120; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}

/** What axe finds under these roots, as readable lines. `rules` narrows the scan to them. */
async function violations(page: Page, roots: string[], rules?: string[]): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  for (const root of roots) builder = builder.include(root);
  builder = rules ? builder.withRules(rules) : builder.withTags(AXE_TAGS);
  const result = await builder.analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

/** The same state scanned in both themes, back to light after. */
async function scanBoth(page: Page, state: string, roots: string[], rules?: string[]): Promise<void> {
  await settled(page);
  expect(await violations(page, roots, rules), `${state}, light`).toEqual([]);
  await setTheme(page, "dark");
  expect(await violations(page, roots, rules), `${state}, dark`).toEqual([]);
  await setTheme(page, "light");
}

/** Nothing scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(widths.scroll, `${where}: the page is wider than the screen`).toBeLessThanOrEqual(widths.inner);
}

/** Visible buttons under these roots whose hit box (the `::after` of ui/touch.ts included) is under 44px. */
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

/** The read says screening has begun, so a save that removes an exclusion's wording has to say so. */
async function screeningBegun(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    body.data.screening_began_at = "2026-01-05T00:00:00Z";
    await route.fulfill({ response, json: body });
  });
}

/** Press the grip of a criterion and carry it, with the real mouse, over another box. The button stays down. */
async function carry(page: Page, from: Locator, over: Locator): Promise<void> {
  const grip = (await from.locator("xpath=..").locator("[data-grip]").boundingBox())!;
  const target = (await over.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 20 });
}

/** Let go. The drag library stops every click at the document for a moment after it: wait until one arrives again. */
async function drop(page: Page): Promise<void> {
  await page.mouse.up();
  await page.waitForFunction(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    let arrived = false;
    probe.addEventListener("click", () => (arrived = true));
    probe.dispatchEvent(new MouseEvent("click")); // it does not bubble, so nothing else hears it
    probe.remove();
    return arrived;
  });
}

test.describe("Criteria board", () => {
  // A click that cannot land fails in seconds, with the reason, not at the test timeout.
  test.use({ actionTimeout: 10_000, viewport: { width: 1600, height: 900 } });
  // Each case makes and saves a project through the UI before it begins, some with two windows.
  test.beforeEach(() => test.slow());

  test("a criterion dragged to another element is saved there, on the same side", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "drag", [
      ["exclude", "Population", "Children"],
      ["include", OUTCOMES, "Mortality"],
    ]);
    await screeningBegun(page);
    await openBoard(page, projectId);

    const dragged = criterion(page, "Population: Exclude 1");
    await dragged.focus();
    // Dropped over the Include list of the target column.
    await carry(page, dragged, criterion(page, `${OUTCOMES}: Include 1`));
    await drop(page);

    await expect(criterion(page, `${OUTCOMES}: Exclude 1`)).toHaveValue("Children");
    await expect(criterion(page, `${OUTCOMES}: Include 1`)).toHaveValue("Mortality");
    await expect(criterion(page, `${OUTCOMES}: Include 2`)).toHaveCount(0);
    await expect(dragged).toHaveCount(0);
    await expect(moved(page, "Children", `${OUTCOMES}: Exclude`)).toHaveCount(1);
    // The criterion that had the cursor still has it, in its new column.
    await expect(criterion(page, `${OUTCOMES}: Exclude 1`)).toBeFocused();

    const dialog = await openSaveDialog(page);
    await expect(changeOf(page, "Population: Exclude").locator("del")).toHaveText("Children");
    await expect(changeOf(page, `${OUTCOMES}: Exclude`).locator("ins")).toHaveText("Children");
    await expect(dialog.getByText(EXCLUSION_NOTICE)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(criterion(page, `${OUTCOMES}: Exclude 1`)).toHaveValue("Children", { timeout: 30_000 });
    await expect(criterion(page, "Population: Exclude 1")).toHaveCount(0);
    // The control for the missing notice above: taking the exclusion out does bring it.
    await page.getByRole("button", { name: `Remove item 1 from ${OUTCOMES}: Exclude` }).click();
    await expect((await openSaveDialog(page)).getByText(EXCLUSION_NOTICE)).toBeVisible();
  });

  test("a colleague removes a neighbour of the carried criterion: the carried text is the one that moves", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "carried", [
      ["include", "Population", "First"],
      ["include", "Population", "Second"],
      ["include", "Population", "Third"],
    ]);
    await openBoard(page, projectId);
    const other = await boardWindow(browser, projectId);

    await carry(page, criterion(page, "Population: Include 2"), column(page, OUTCOMES));
    await other.getByRole("button", { name: "Remove item 1 from Population: Include" }).click();
    await saveOnPage(other);
    // The page reads again when the network comes back; nothing is edited, so it takes what it reads.
    // (Coming back to the tab reads too, but dnd-kit drops the drag on that.)
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await expect(criterion(page, "Population: Include 1")).toHaveValue("Second");
    await expect(criterion(page, "Population: Include 3")).toHaveCount(0);
    await drop(page);

    await expect(criterion(page, `${OUTCOMES}: Include 1`)).toHaveValue("Second");
    await expect(criterion(page, "Population: Include 1")).toHaveValue("Third");
    await expect(criterion(page, "Population: Include 2")).toHaveCount(0);
  });

  test("the same by keyboard alone, with the focus following", async ({ page }) => {
    // Narrow enough that the Outcomes column starts out of sight.
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "keyboard", [["include", "Population", "Adults"]]);
    await page.goto(documentUrl(projectId));
    await expect(viewTab(page, "Criteria board")).toBeVisible({ timeout: 30_000 });
    await tabTo(page, viewTab(page, "Criteria board"));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/protocolTab=board/);
    await expect(viewTab(page, "Criteria board")).toBeFocused();

    await tabTo(page, moveButton(page, "Population: Include 1"));
    await page.keyboard.press("Enter");
    const outcomes = page.getByRole("menuitem", { name: OUTCOMES, exact: true });
    await arrowDownTo(page, outcomes);
    await page.keyboard.press("Enter");

    await expect(moveButton(page, `${OUTCOMES}: Include 1`)).toBeFocused();
    await expect(moveButton(page, `${OUTCOMES}: Include 1`)).toBeInViewport({ ratio: 1 });
    await expect(criterion(page, `${OUTCOMES}: Include 1`)).toHaveValue("Adults");
    await expect(moved(page, "Adults", `${OUTCOMES}: Include`)).toHaveCount(1);

    await tabTo(page, page.getByRole("button", { name: "Save", exact: true }), "Shift+Tab");
    await page.keyboard.press("Enter");
    const dialog = saveDialog(page);
    await tabTo(page, dialog.getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();

    // The focus goes back to the bar, on Versions, which is drawn at this width.
    await expect(page.getByRole("button", { name: /^Versions/ })).toBeFocused();
    await page.keyboard.press("Enter");
    const items = page.getByRole("dialog", { name: "Versions" }).getByRole("list", { name: "Versions" }).getByRole("listitem");
    await expect(items.first()).toContainText("Edited");
  });

  test("two windows: the destination changed meanwhile; Load latest loses nothing", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "clash", [["include", "Population", "Adults"]]);
    await openBoard(page, projectId);
    const other = await boardWindow(browser, projectId);
    await expect(criterion(other, "Population: Include 1")).toHaveValue("Adults");

    await addCriterion(page, "include", OUTCOMES, "Mortality");
    await saveOnPage(page);

    await moveButton(other, "Population: Include 1").click();
    await other.getByRole("menuitem", { name: OUTCOMES, exact: true }).click();
    await expect(criterion(other, `${OUTCOMES}: Include 1`)).toHaveValue("Adults");
    // A pointer's move stays in the column it worked in: no row took the place, so the side's Add.
    await expect(other.getByRole("button", { name: "Add include criterion for Population" })).toBeFocused();
    await sendSave(other);
    const notice = other.getByRole("group", { name: /^Someone else changed these fields/ });
    await expect(notice).toContainText(`${OUTCOMES}: Include`);
    await notice.getByRole("button", { name: "Load latest" }).click();
    await expect(notice).toBeHidden();
    await expect(criterion(other, "Population: Include 1"), "the moved criterion is in no list").toHaveValue("Adults");
    await expect(criterion(other, `${OUTCOMES}: Include 1`)).toHaveValue("Mortality");
    await expect(criterion(other, `${OUTCOMES}: Include 2`)).toHaveCount(0);
    await expect(other.getByRole("button", { name: "Save", exact: true }), "something is left unsaved").toHaveCount(0);

    const reader = await boardWindow(browser, projectId);
    await expect(criterion(reader, "Population: Include 1")).toHaveValue("Adults");
    await expect(criterion(reader, `${OUTCOMES}: Include 1`)).toHaveValue("Mortality");
  });

  test("one form: edits cross the two views and only leaving the tab asks", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "one form");
    await page.goto(documentUrl(projectId));
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" });
    await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
    await addCriterion(page, "include", "Population", "From the document");

    await viewTab(page, "Criteria board").click();
    await expect(criterion(page, "Population: Include 1")).toHaveValue("From the document");
    await expect(ask).toHaveCount(0);
    await addCriterion(page, "exclude", OUTCOMES, "From the board");

    await viewTab(page, "Document").click();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Unsaved title");
    await expect(criterion(page, `${OUTCOMES}: Exclude 1`)).toHaveValue("From the board");
    await expect(ask).toHaveCount(0);

    await viewTab(page, "Criteria board").click();
    await page.getByTestId("app-shell").getByRole("button", { name: "Overview", exact: true }).click();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/protocolTab=board/);
    await expect(criterion(page, `${OUTCOMES}: Exclude 1`)).toHaveValue("From the board");
  });

  test("the board, Search and back: the text typed on the board stays, and nothing asks", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "search and back");
    await openBoard(page, projectId);
    await addCriterion(page, "include", "Population", "From the board");
    const entry = (name: RegExp) => page.getByTestId("app-shell").getByRole("complementary").getByRole("button", { name });
    await entry(/^Search/).click();
    await expect(page.getByRole("heading", { name: "Build your PubMed search" })).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await entry(/^Research question/).click();
    await viewTab(page, "Criteria board").click();
    await expect(criterion(page, "Population: Include 1")).toHaveValue("From the board");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  for (const width of [320, 360, 375, 390, 414]) {
    test(`the bar at ${width}px: every control whole, none over another, with unsaved edits`, async ({ browser }) => {
      const page = await phone(browser, width);
      const projectId = await savedProtocol(page, `bar ${width}`);
      await page.goto(documentUrl(projectId));
      await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
      const header = page.locator("header");
      const total = header.getByRole("button", { name: /^\d+ left$/ });

      for (const view of ["Document", "Criteria board"] as const) {
        await expect(viewTab(page, view)).toHaveAttribute("aria-selected", "true");
        await expect(viewTab(page, view)).toBeVisible();
        await expect(header.getByRole("button", { name: "Save", exact: true })).toBeVisible();
        // By touch, under 340px, the page's name is cut beside Export, More actions and Save.
        expect(await barFaults(page, { wholeCrumbs: width >= 340 }), `${view} at ${width}px`).toEqual([]);
        await expectNoSidewaysScroll(page, view);
        await expect(total).toBeHidden();
        for (const name of ["Connect AI agent", /^Versions/]) {
          await expect(header.getByRole("button", { name })).toBeVisible({ visible: width >= 440 });
        }
        await header.getByRole("button", { name: "More actions" }).click();
        const items = page.getByRole("menuitem");
        await expect(items.first()).toHaveText(/^\d+ left$/);
        await page.keyboard.press("Escape");
        await expect(items).toHaveCount(0);
        if (view === "Document") {
          await viewTab(page, "Criteria board").click();
          await expect(column(page, "Population")).toBeVisible();
        }
      }
    });
  }

  test("the bar at 600, 768, 1088 and 1440px holds total, Versions and Save without overlap", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "bar desktop");
    await openBoard(page, projectId);
    await addCriterion(page, "include", "Population", "Unsaved");
    const header = page.locator("header");
    for (const bar of [600, 768, 1088, 1440]) {
      await setBarWidth(page, bar);
      await expect(viewTab(page, "Document")).toBeVisible();
      await expect(viewTab(page, "Criteria board")).toBeVisible();
      await expect(header.getByRole("button", { name: /^\d+ left$/ })).toBeVisible();
      await expect(header.getByRole("button", { name: "Save", exact: true })).toBeVisible();
      await expect(header.getByRole("button", { name: /^Versions/ })).toBeVisible();
      expect(await barFaults(page), `bar of ${bar}px`).toEqual([]);
      await expectNoSidewaysScroll(page, `bar of ${bar}px`);
    }
  });

  test("the sidebar and the drawer: axe contrast is clean in light and dark, and the handle controls the panel", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "sidebar");
    await openBoard(page, projectId);
    const rail = page.getByTestId("app-shell").getByRole("button", { name: /^Research question/ });
    await expect(rail).toHaveAttribute("aria-current", "page");
    const handle = page.getByRole("separator").first();
    const controlled = await handle.getAttribute("aria-controls");
    await expect(page.locator(`[id="${controlled}"]`)).toHaveCount(1);
    await expect(page.locator(`[id="${controlled}"]`).getByRole("button", { name: /^Registration\s*, \d+ to register$/ })).toBeVisible();
    await scanBoth(page, "sidebar", [`[id="${controlled}"]`], ["color-contrast"]);

    await page.setViewportSize({ width: 360, height: 740 });
    await page.getByRole("button", { name: "Open menu" }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("button", { name: /^Research question/ })).toBeVisible();
    await scanBoth(page, "drawer", ['[role="dialog"]'], ["color-contrast"]);
  });

  test("a phone: the board scrolls sideways, the page does not, and nothing is under 44px", async ({ browser }) => {
    const page = await phone(browser, 360);
    const projectId = await savedProtocol(page, "phone", [["include", "Population", "Adults"]]);
    await openBoard(page, projectId);
    const board = page.getByRole("region", { name: "Criteria by element" });
    expect(await board.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0);
    await expectNoSidewaysScroll(page, "board");
    expect(await smallTargets(page, ["main", "header"]), "board targets").toEqual([]);
    await expect(page.locator("[data-grip]:visible")).toHaveCount(0);

    await board.evaluate((e) => e.scrollTo({ left: e.scrollWidth, behavior: "instant" }));
    await expect(column(page, "General criteria")).toBeInViewport({ ratio: 0.9 });
    await expectNoSidewaysScroll(page, "board at its end");

    await moveButton(page, "Population: Include 1").tap();
    const items = page.getByRole("menuitem");
    await expect(items.first()).toBeVisible();
    await settled(page);
    expect(await smallTargets(page, ['[role="menu"]']), "menu targets").toEqual([]);
    await page.getByRole("menuitem", { name: OUTCOMES, exact: true }).tap();
    await expect(criterion(page, `${OUTCOMES}: Include 1`)).toHaveValue("Adults");
    await expect(moved(page, "Adults", `${OUTCOMES}: Include`)).toHaveCount(1);
    await expectNoSidewaysScroll(page, "after the move");
  });

  test("read by a member who is not a manager", async ({ page, browser }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "reader", [["include", "Population", "Adults"]]);
    const reader = await boardWindow(browser, projectId, REVIEWER_B_EMAIL);
    await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
    await expect(criterion(reader, "Population: Include 1")).toHaveValue("Adults");
    await expect(criterion(reader, "Population: Include 1")).toHaveAttribute("readonly", "");
    await criterion(reader, "Population: Include 1").focus();
    await reader.keyboard.type("nope");
    await expect(criterion(reader, "Population: Include 1")).toHaveValue("Adults");
    await expect(reader.getByRole("button", { name: /^(Add|Move to|Remove item|Save)/ })).toHaveCount(0);
    await expect(reader.locator("[data-grip]")).toHaveCount(0);
  });

  test("axe is clean in light and dark: board, open menu, empty board", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await savedProtocol(page, "axe");
    const surface = ["main", "header"];
    await openBoard(page, projectId);
    await scanBoth(page, "empty board", surface);

    await addCriterion(page, "include", "Population", "Adults");
    await addCriterion(page, "exclude", OUTCOMES, "Costs");
    await addCriterion(page, "include", "General criteria", "English");
    await scanBoth(page, "board", surface);

    await moveButton(page, "Population: Include 1").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await scanBoth(page, "open menu", ['[role="menu"]']);
  });
});
