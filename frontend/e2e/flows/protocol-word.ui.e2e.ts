/**
 * The header's Export menu in a real browser, on the real API and database: the Word file by
 * keyboard alone, the unsaved question, a download that fails and one that fails late, a reviewer
 * and an outsider, the previous API, the bar where it folds by mouse and by touch, and a phone.
 * Answered here: the failures of the Word route, what the previous API leaves out, the longest
 * label and the draft. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { readFile } from "node:fs/promises";

import { expect, test, type Download, type Locator, type Page, type Route } from "@playwright/test";

import { protocolExport } from "../../lib/copy/protocolExport";
import { protocolFinal } from "../../lib/copy/protocolFinal";
import { authHeaders } from "../_fixtures/api";
import { loginViaUi, loginViaUiAs } from "../_fixtures/auth";
import {
  ALERT,
  box,
  draftButton,
  draftRoute,
  type Fields,
  finishDraft,
  MENU,
  onlyThisMachine,
  openProtocol,
  PAGE,
  saveFields,
  setTheme,
  tabTo,
  violations,
} from "../_fixtures/draft-route";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, REVIEWER_B_EMAIL, REVIEWER_C_EMAIL } from "../_fixtures/fixture-ids";
import { arrowDownTo } from "../_fixtures/keyboard";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { expectFitsPhone, settled, touchPage } from "../_fixtures/phone";
import { goToSearchView, mark, openProtocolOf, savedProject, saveOnPage, stored, touchProject, windowOf } from "../_fixtures/protocol-final";
import { barFaults, setBarWidth } from "../_fixtures/top-bar";

const BASE: Fields = {
  review_title: "Base title",
  "protocol_metadata.review_question": "Does telehealth lower HbA1c more than usual care?",
  condition_studied: "Diabetes",
};
/** The version `savedProject` leaves: the empty project is v1. */
const SAVED = 2;
const WORD_ROUTE = /\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol\/word$/;
const READ_ROUTE = /\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/;

test.afterEach(removeMade);

const header = (page: Page): Locator => page.locator("header");
// Under an open menu or dialog the bar is hidden from roles, though it is painted.
const exportButton = (page: Page): Locator => header(page).getByRole("button", { name: protocolExport.button, exact: true, includeHidden: true });
const item = (page: Page, name: string): Locator => page.getByRole("menuitem", { name, exact: true });
const title = (page: Page): Locator => page.getByLabel("Title", { exact: true });
const question = (page: Page): Locator => page.getByRole("alertdialog", { name: protocolExport.unsavedTitle });
const failure = (page: Page): Locator => page.getByRole("alertdialog", { name: protocolExport.failedTitle });
const versionsDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Versions" });
const preparing = (page: Page): Locator => page.getByRole("status", { includeHidden: true }).filter({ hasText: protocolExport.preparing });
const toast = (page: Page, text: string): Locator => page.locator("[data-sonner-toast]").getByText(text, { exact: true });

/** Export, then Download Word, with the mouse. */
async function chooseWord(page: Page): Promise<void> {
  await exportButton(page).click();
  await item(page, protocolExport.word).click();
}

/** What a press downloads: its name and its bytes. */
async function downloaded(page: Page, press: () => Promise<unknown>): Promise<{ name: string; bytes: Buffer }> {
  const [download] = await Promise.all([page.waitForEvent("download"), press()]);
  return { name: download.suggestedFilename(), bytes: await readFile(await (download as Download).path()) };
}

/** A Word file of the saved version: a zip, with the project's name and the version in its name. */
function expectWord(file: { name: string; bytes: Buffer }, version: number): void {
  expect(file.name).toMatch(new RegExp(`^e2e-[a-z0-9-]+-protocol-v${version}\\.docx$`));
  expect(file.bytes.subarray(0, 2).toString("latin1")).toBe("PK");
  expect(file.bytes.length).toBeGreaterThan(5000);
}

/** The CORS headers a routed answer needs, as the real API sends them. */
async function cors(route: Route): Promise<Record<string, string>> {
  return {
    "access-control-allow-origin": (await route.request().headerValue("origin")) ?? "*",
    "access-control-allow-credentials": "true",
  };
}

async function refuse(route: Route): Promise<void> {
  const json = { ok: false, error: { code: "INTERNAL", message: "Boom: the server's own words" }, trace_id: "e2e" };
  await route.fulfill({ status: 500, headers: await cors(route), json });
}

/** The Word route held: each request waits until the test lets it go, to fail or to go through. */
async function holdWord(page: Page) {
  const held: ((fails: boolean) => Promise<void>)[] = [];
  made.routed.add(page);
  await page.route(WORD_ROUTE, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    held.push((fails) => (fails ? refuse(route) : route.fallback()));
  });
  return {
    async release(fails: boolean): Promise<void> {
      await expect.poll(() => held.length, { message: "a request is held" }).toBeGreaterThan(0);
      await held.shift()!(fails);
    },
  };
}

/** The protocol read as `change` leaves it, for what no real project can be made to say. */
async function readAs(page: Page, change: (data: Record<string, any>) => void): Promise<void> {
  made.routed.add(page);
  await page.route(READ_ROUTE, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.data) change(body.data);
    await route.fulfill({ response, json: body });
  });
}

test.describe("The Export menu and the Word file", () => {
  test.use({ actionTimeout: 10_000 });
  test.beforeEach(() => test.slow());

  test("by keyboard alone: open Export and download the Word file", async ({ page }) => {
    await savedProject(page, "word keyboard", BASE);
    await tabTo(page, exportButton(page));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem")).toHaveText([protocolExport.word, protocolExport.copyProspero, protocolExport.exportMd]);
    await arrowDownTo(page, item(page, protocolExport.word));
    expectWord(await downloaded(page, () => page.keyboard.press("Enter")), SAVED);
    await expect(toast(page, protocolExport.wordDone)).toBeVisible();
    await expect(exportButton(page)).toBeFocused();
  });

  test("unsaved edits are asked about, Cancel downloads nothing, and once saved there is no question", async ({ page }) => {
    await savedProject(page, "word unsaved", BASE);
    let requests = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && WORD_ROUTE.test(request.url())) requests++;
    });
    await title(page).fill("Typed and not saved");
    await chooseWord(page);
    await expect(question(page)).toContainText(protocolExport.unsavedBody);
    await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question(page)).toHaveCount(0);
    await expect(exportButton(page)).toBeFocused();
    expect(requests, "Cancel asks the server nothing").toBe(0);

    await chooseWord(page);
    expectWord(await downloaded(page, () => question(page).getByRole("button", { name: protocolExport.unsavedGo }).click()), SAVED);
    await expect(title(page)).toHaveValue("Typed and not saved");

    await saveOnPage(page);
    expectWord(await downloaded(page, () => chooseWord(page)), SAVED + 1);
    await expect(question(page)).toHaveCount(0);
  });

  test("a failed download says so without the server's words, and Try again gets the file", async ({ page }) => {
    await savedProject(page, "word fails", BASE);
    made.routed.add(page);
    await page.route(WORD_ROUTE, async (route) => (route.request().method() === "GET" ? refuse(route) : route.fallback()), { times: 1 });
    await chooseWord(page);
    await expect(failure(page)).toContainText(protocolExport.failedBody);
    await expect(failure(page)).not.toContainText("Boom");
    expectWord(await downloaded(page, () => failure(page).getByRole("button", { name: protocolExport.retry }).click()), SAVED);
    await expect(failure(page)).toHaveCount(0);
  });

  test("at 1280 the final mark's label is on the bar, and Withdraw by keyboard leaves no empty More actions", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const seat = await savedProject(page, "word withdraw", BASE);
    await mark(seat, "final");
    await openProtocolOf(seat);
    const bar = await header(page).evaluate((element) => element.getBoundingClientRect().width);
    expect(bar, "the sidebar is open").toBeLessThan(1080);
    await expect(page.locator("#protocol-final-label")).toBeVisible();

    const more = page.getByRole("button", { name: "More actions" });
    await tabTo(page, more);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem")).toHaveText([protocolFinal.withdrawButton]);
    await expect(item(page, protocolFinal.withdrawButton)).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog", { name: protocolFinal.withdrawTitle });
    await tabTo(page, dialog.getByRole("button", { name: protocolFinal.withdrawConfirm, exact: true }));
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeHidden();
    await expect.poll(() => page.evaluate(() => (document.activeElement?.closest("header") ? document.activeElement.tagName : "outside the bar"))).toBe("BUTTON");
  });

  test("a reviewer downloads; somebody outside the project gets 403", async ({ page, browser }) => {
    const seat = await savedProject(page, "word reviewer", BASE);
    const { page: reader } = await windowOf(browser, seat.projectId, REVIEWER_C_EMAIL, "reviewer");
    await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
    expectWord(await downloaded(reader, () => chooseWord(reader)), SAVED);

    const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl });
    made.windows.add(context);
    const outsider = await context.newPage();
    await onlyThisMachine(outsider);
    const token = await loginViaUiAs(outsider, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
    const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${seat.projectId}/protocol/word`;
    const answer = await outsider.request.get(url, { headers: authHeaders(token, createTraceId("e2e-word")) });
    expect(answer.status()).toBe(403);
  });

  test("against the previous API the menu holds its two items, and a draft and a save work", async ({ page }) => {
    const server = await draftRoute(page, { word: false });
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("word previous"));
    await openProtocol(page);
    await box(page).fill("telehealth diabetes");
    await draftButton(page).click();
    await expect.poll(() => server.posts.length).toBe(1);
    await finishDraft(page, server, token, projectId);
    await expect(title(page)).toHaveValue("Drafted title");
    await title(page).fill("Saved against the previous API");
    await saveOnPage(page);
    expect((await stored({ page, token, projectId })).document.review_title).toBe("Saved against the previous API");
    await exportButton(page).click();
    await expect(page.getByRole("menuitem")).toHaveText([protocolExport.copyProspero, protocolExport.exportMd]);
  });

  /** Where the caret is, whatever holds it. */
  const focused = (dialog: Locator) => expect(dialog, "the dialog itself has the focus").toBeFocused();

  for (const under of ["the page", "Versions"] as const) {
    test(`a download that fails while the person is in ${under}: the dialog takes the focus, keys meant for the text do not close it, and closing goes back`, async ({ page }) => {
      await savedProject(page, "word late", BASE);
      const word = await holdWord(page);
      await chooseWord(page);
      await expect(preparing(page)).toHaveCount(1);
      // The menu gives the focus back as it fades: the person moves on after that.
      await expect(exportButton(page)).toBeFocused();
      let back: Locator;
      if (under === "Versions") {
        await header(page).getByRole("button", { name: /^Versions/ }).click();
        await expect(versionsDialog(page)).toBeVisible();
        back = versionsDialog(page).getByRole("button", { name: "Close" });
        await back.focus();
      } else {
        back = title(page);
        await back.click();
        await page.keyboard.type(" typed");
      }
      await word.release(true);
      await expect(failure(page)).toBeVisible();
      await focused(failure(page));
      await page.keyboard.press("Space");
      await page.keyboard.press("Enter");
      await settled(page);
      await expect(failure(page)).toBeVisible();
      await focused(failure(page));
      await page.keyboard.press("Escape");
      await expect(failure(page)).toHaveCount(0);
      await expect(back).toBeFocused();
    });
  }

  test("offline: Try again fails at once, the dialog keeps the focus, and a stray Enter asks nothing", async ({ page, context }) => {
    await savedProject(page, "word offline", BASE);
    let requests = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && WORD_ROUTE.test(request.url())) requests++;
    });
    await context.setOffline(true);
    await chooseWord(page);
    await expect(failure(page)).toBeVisible();
    await focused(failure(page));
    expect(requests).toBe(1);
    await failure(page).getByRole("button", { name: protocolExport.retry }).click();
    await expect.poll(() => requests).toBe(2);
    await settled(page);
    await expect(failure(page)).toBeVisible();
    await focused(failure(page));
    await page.keyboard.press("Enter");
    await settled(page);
    await expect(failure(page)).toBeVisible();
    expect(requests, "Enter asked nothing").toBe(2);
    await context.setOffline(false);
  });

  test("under an open dialog the preparing line is still said, and the bar's row is hidden as a whole", async ({ page }) => {
    await savedProject(page, "word hidden", BASE);
    const word = await holdWord(page);
    await chooseWord(page);
    await header(page).getByRole("button", { name: /^Versions/ }).click();
    await expect(versionsDialog(page)).toBeVisible();
    await expect(preparing(page)).toHaveCount(1);
    expect(await preparing(page).evaluate((line) => line.closest("[aria-hidden='true']") === null), "the line can be heard").toBe(true);
    const hidden = await exportButton(page).evaluate((button) => {
      const around = button.closest("[aria-hidden='true']");
      const buttons = [...document.querySelectorAll("header button")];
      return { whole: !!around && buttons.every((other) => around.contains(other)), alone: around === button };
    });
    expect(hidden).toEqual({ whole: true, alone: false });
    await word.release(false);
    await expect(preparing(page)).toHaveCount(0);
  });

  test("a failure that comes back after the page was left is said in a toast", async ({ page }) => {
    await savedProject(page, "word left", BASE);
    const word = await holdWord(page);
    await chooseWord(page);
    await expect(preparing(page)).toHaveCount(1);
    await page.locator("body").press("g");
    await page.locator("body").press("a");
    await expect(page).toHaveURL(/tab=articles/);
    await expect(exportButton(page)).toHaveCount(0);
    await word.release(true);
    await expect(toast(page, protocolExport.failedTitle)).toBeVisible();
    await expect(failure(page)).toHaveCount(0);
  });

  /**
   * Both sides of every width where the bar changes (440 to 1440), and the widths of the plan's
   * risks. `protocol-final.ui.e2e.ts` sweeps every 40 px by mouse, with Export in the bar.
   */
  const WIDTHS = [328, 390, 412, 428, 439, 440, 491, 492, 599, 600, 619, 620, 639, 640, 739, 740, 767, 768, 792, 799, 800, 823, 824, 955, 956, 987, 988, 1000, 1022, 1047, 1048, 1119, 1120, 1439, 1440];
  const DOWN = [...WIDTHS].reverse();

  /** The bar at each width; the page's name is whole from 400 px up. */
  async function sweep(page: Page, state: string, section = "Protocol", widths: number[] = DOWN): Promise<void> {
    for (const width of widths) {
      const where = `${state}, a bar of ${width}px`;
      await setBarWidth(page, width);
      await expect(exportButton(page), where).toBeVisible();
      expect(await barFaults(page, width < 400 ? {} : { section }), where).toEqual([]);
    }
  }

  for (const input of ["mouse", "touch"] as const) {
    // By mouse, only what `protocol-final.ui.e2e.ts` does not sweep.
    const touch = input === "touch";
    const states = touch ? "a manager with changes and unsaved edits, the longest texts, the previous API, a reader" : "the previous API";
    test(`the bar holds Export from 328 to 1440 by ${input}: ${states}`, async ({ page, browser }) => {
      // By touch five states of 35 widths, by mouse one: under a minute and a half, with room.
      test.setTimeout(touch ? 240_000 : 120_000);
      const target = input === "touch" ? await touchPage(browser, 1280, 800) : page;
      const seat = await savedProject(target, "word bar", BASE);
      expect(await target.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(input === "touch");
      target.on("dialog", (dialog) => void dialog.accept());
      await mark(seat, "final");
      await saveFields(target, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" });
      const fill = () => title(target).fill("Unsaved title");

      // Each answer in turn, over what the real API says.
      let change: (data: Record<string, any>) => void = () => {};
      await readAs(target, (data) => change(data));
      const open = async () => {
        await openProtocolOf(seat);
        await fill();
      };
      const nothingMissing = (data: Record<string, any>) => {
        data.version = 100;
        for (const need of data.needs) need.missing = false;
      };
      const twelve = (data: Record<string, any>) => data.needs.slice(0, 12).map((need: { key: string }) => need.key);

      if (touch) {
        await open();
        await sweep(target, "final with changes, something missing");
      }
      change = (data) => {
        nothingMissing(data);
        Object.assign(data.marks.final, { version: 100, changed: twelve(data) });
      };
      await open();
      await expect(target.locator("#protocol-final-label")).toHaveText(/^Final · v100 · .+ · 12 changes since$/);
      if (touch) await sweep(target, "the longest label");
      // A window of 1280 with the sidebar open: the label is on the bar.
      await target.setViewportSize({ width: 1280, height: 800 });
      await settled(target);
      await expect(target.locator("#protocol-final-label")).toBeVisible();
      // As the API before the final mark and the Word file answers, and as the one before the Word file.
      change = (data) => {
        nothingMissing(data);
        delete data.marks;
        delete data.word;
      };
      await open();
      await sweep(target, "the previous API, a long version label");
      await open();
      await goToSearchView(target);
      await sweep(target, "the previous API, in Search", "Search");
      if (!touch) return;
      change = (data) => {
        nothingMissing(data);
        data.marks.final = null;
      };
      await open();
      await sweep(target, "not final, nothing missing");

      const window = await touchPage(browser, 1280, 800);
      const { page: reader } = await windowOf(window, seat.projectId, REVIEWER_C_EMAIL, "reviewer");
      await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
      await sweep(reader, "a reader, final with changes");
    });
  }

  test("a phone in light and dark: the bar, the open menu and both states of the dialog fit, 44px targets, axe", async ({ browser }) => {
    test.setTimeout(180_000);
    const seat = await touchProject(browser, [360, 740], "word phone", BASE);
    const { page } = seat;
    const both = async (where: string, roots: string[]) => {
      for (const scheme of ["light", "dark"] as const) {
        await setTheme(page, scheme);
        await expectFitsPhone(page, `${where}, ${scheme}`, roots);
        expect(await violations(page, roots), `${where}, ${scheme}`).toEqual([]);
      }
    };
    await title(page).fill("Unsaved title");
    await both("the bar", PAGE);
    await exportButton(page).click();
    await expect(page.getByRole("menuitem")).toHaveCount(3);
    await both("the Export menu", MENU);
    await item(page, protocolExport.word).click();
    await expect(question(page)).toBeVisible();
    await both("the unsaved question", ALERT);
    made.routed.add(page);
    await page.route(WORD_ROUTE, async (route) => (route.request().method() === "GET" ? refuse(route) : route.fallback()), { times: 1 });
    await question(page).getByRole("button", { name: protocolExport.unsavedGo }).click();
    await expect(failure(page)).toBeVisible();
    await both("the failure", ALERT);
  });
});
