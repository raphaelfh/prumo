/**
 * The final mark in a real browser, on the real API and database: marking with open fields, recording
 * an amendment, withdrawing, two managers at once, a field that clashes while an amendment is being
 * recorded, a reviewer, the previous API, a final protocol emptied by a restore, where the focus goes,
 * the changes scrolled by keyboard, the bar at every width, by mouse and by touch, and a phone.
 * Only the previous API and the longest label are answered here. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { protocolFinal } from "../../lib/copy/protocolFinal";
import {
  ALERT,
  box,
  DIALOG,
  draftButton,
  draftRoute,
  type Fields,
  finishDraft,
  LONG_WORD,
  MENU,
  openProtocol,
  PAGE,
  saveFields,
  setTheme,
  tabTo,
  violations,
} from "../_fixtures/draft-route";
import { REVIEWER_B_EMAIL, REVIEWER_C_EMAIL } from "../_fixtures/fixture-ids";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { loginViaUi } from "../_fixtures/auth";
import { expectFitsPhone, settled, touchPage } from "../_fixtures/phone";
import {
  beginScreening,
  choose,
  goToSearchView,
  mark,
  more,
  openProtocolOf,
  savedProject,
  saveOnPage,
  type Seat,
  stored,
  storedVersion,
  storedVersions,
  touchProject,
  windowOf,
} from "../_fixtures/protocol-final";
import { barFaults, setBarWidth } from "../_fixtures/top-bar";

const QUESTION = "Does telehealth lower HbA1c more than usual care?";
const BASE: Fields = { review_title: "Base title", "protocol_metadata.review_question": QUESTION, condition_studied: "Diabetes" };
/** The version `savedProject` leaves: the empty project is v1, the starting point. */
const SAVED = 2;
/** 2,000 characters, the most a reason may have. */
const LONG_REASON = "The panel asked for a wider population. ".repeat(50);

test.afterEach(removeMade);

const label = (page: Page): Locator => page.locator("#protocol-final-label");
const markButton = (page: Page): Locator => page.locator("header").getByRole("button", { name: protocolFinal.markButton, exact: true });
const amendButton = (page: Page): Locator => page.locator("header").getByRole("button", { name: protocolFinal.amendButton, exact: true });
const versionsButton = (page: Page): Locator => page.locator("header").getByRole("button", { name: /^Versions/ });
const markDialog = (page: Page): Locator => page.getByRole("dialog", { name: protocolFinal.markTitle });
const amendDialog = (page: Page): Locator => page.getByRole("dialog", { name: protocolFinal.amendTitle });
const withdrawDialog = (page: Page): Locator => page.getByRole("alertdialog", { name: protocolFinal.withdrawTitle });
const versionsDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Versions" });
const confirmMark = (page: Page): Locator => markDialog(page).getByRole("button", { name: /^Mark as final/ });
const confirmAmend = (page: Page): Locator => amendDialog(page).getByRole("button", { name: protocolFinal.amendButton });
const confirmWithdraw = (page: Page): Locator => withdrawDialog(page).getByRole("button", { name: protocolFinal.withdrawConfirm, exact: true });
const cancel = (dialog: Locator): Locator => dialog.getByRole("button", { name: "Cancel" });
const reason = (page: Page): Locator => page.getByLabel(protocolFinal.reason);
const changes = (page: Page): Locator => amendDialog(page).getByRole("list", { name: protocolFinal.changesSinceLabel });
const marksIn = (page: Page): Locator => versionsDialog(page).getByRole("list", { name: protocolFinal.marksLabel }).getByRole("listitem");
const title = (page: Page): Locator => page.getByLabel("Title", { exact: true });
const clash = (page: Page): Locator => page.getByRole("group", { name: /^Someone else changed these fields/ });
const loadLatest = (page: Page): Locator => clash(page).getByRole("button", { name: "Load latest" });
const keepMine = (page: Page): Locator => clash(page).getByRole("button", { name: "Keep mine" });
/** What the amend dialog opens on, and what a keyboard scrolls. */
const changesRegion = (page: Page): Locator => amendDialog(page).getByRole("region", { name: protocolFinal.changesSinceLabel });
const menuItems = (page: Page): Locator => page.getByRole("menuitem");
/** "Final · v2 · Dec 26, 2026": the date as the page writes dates. */
const finalLabel = (version: number, since = ""): RegExp => new RegExp(`^Final · v${version} · [A-Z][a-z]{2} \\d{1,2}, \\d{4}${since}$`);

/** Opens More actions, says what it holds, and closes it; where the bar draws no More actions, nothing. */
async function menuOf(page: Page): Promise<string[]> {
  await expect(versionsButton(page).or(more(page)).first()).toBeVisible();
  if (!(await more(page).isVisible())) return [];
  await more(page).click();
  await expect(menuItems(page).first()).toBeVisible();
  const items = await menuItems(page).allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(menuItems(page)).toHaveCount(0);
  return items.map((item) => item.trim());
}

/** More actions has nothing to hold and is gone; the exports are in Export. */
async function expectOnlyExports(page: Page): Promise<void> {
  await expect(more(page)).toBeHidden();
  await page.locator("header").getByRole("button", { name: "Export", exact: true }).click();
  await expect(menuItems(page)).toHaveText(["Download Word", "Copy for PROSPERO", "Export .md"]);
  await page.keyboard.press("Escape");
  await expect(menuItems(page)).toHaveCount(0);
}

/** The whole button is in the window and nothing covers its middle. */
async function expectReachable(button: Locator, where: string): Promise<void> {
  await expect(button, where).toBeInViewport({ ratio: 1 });
  const hit = await button.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
  expect(hit, `${where}: something covers it`).toBe(true);
}

test.describe("The final mark", () => {
  test.use({ actionTimeout: 10_000 });
  test.beforeEach(() => test.slow());

  test("by keyboard alone: mark with open fields, change, record the amendment, find both among the versions", async ({ page }) => {
    const seat = await savedProject(page, "final keyboard", BASE);
    const { base_version: first, needs } = await stored(seat);
    const open = needs.filter((need) => need.missing && need.section !== "registration").length;
    const toRegister = needs.filter((need) => need.missing && need.section === "registration").length;
    expect(Math.min(open, toRegister), "both kinds of field are open").toBeGreaterThan(1);

    await tabTo(page, markButton(page));
    await page.keyboard.press("Enter");
    await expect(markDialog(page)).toContainText(protocolFinal.keepEditing);
    await expect(confirmMark(page)).toHaveText(`Mark as final with ${open} open`);
    const goTo = markDialog(page).getByRole("button", { name: /^Go to field / });
    await expect(goTo).toHaveCount(open);
    const registration = markDialog(page).getByRole("button", { name: `Registration fields still open (${toRegister})` });
    await tabTo(page, registration);
    await page.keyboard.press("Enter");
    await expect(goTo).toHaveCount(open + toRegister);

    await tabTo(page, markDialog(page).getByRole("button", { name: "Go to field Rationale", exact: true }));
    await page.keyboard.press("Enter");
    await expect(markDialog(page)).toHaveCount(0);
    const rationale = page.getByLabel("Rationale", { exact: true });
    await expect(rationale).toBeFocused();
    await expect(rationale).toBeInViewport();
    expect((await stored(seat)).marks!.last, "looking marks nothing").toBeNull();

    await tabTo(page, markButton(page), "Shift+Tab");
    await page.keyboard.press("Enter");
    await tabTo(page, confirmMark(page));
    await page.keyboard.press("Enter");
    await expect(page.getByText(protocolFinal.marked)).toBeVisible();
    await expect(label(page)).toHaveText(finalLabel(first));
    await expect(markButton(page)).toHaveCount(0);
    await expect(amendButton(page)).toHaveCount(0);
    await expect(versionsButton(page)).toBeFocused();

    await tabTo(page, page.getByRole("button", { name: "Add include criterion for Population" }));
    await page.keyboard.press("Enter");
    await page.keyboard.type("Adults");
    await page.keyboard.press("Enter");
    await tabTo(page, page.getByLabel("Country", { exact: true }));
    await page.keyboard.type("Brazil");
    await tabTo(page, page.getByRole("button", { name: "Save", exact: true }), "Shift+Tab");
    await page.keyboard.press("Enter");
    await tabTo(page, page.getByRole("dialog", { name: "Save changes" }).getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    // Two fields were saved; the registration one is not a change of the plan.
    await expect(label(page)).toHaveText(finalLabel(first, " · 1 change since"));
    const saved = await stored(seat);
    expect(saved.document.protocol_metadata).toMatchObject({ country: "Brazil" });
    expect(saved.marks!.final!.changed).toEqual(["picots.population.inclusion"]);

    await tabTo(page, amendButton(page), "Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(amendDialog(page)).toContainText(`What changed since v${first}:`);
    await expect(changes(page).locator(":scope > li")).toHaveCount(1);
    await expect(changes(page)).toContainText("Adults");
    await expect(changes(page)).not.toContainText("Brazil");
    await tabTo(page, reason(page));
    await page.keyboard.type("The panel asked for it.");
    await tabTo(page, confirmAmend(page));
    await page.keyboard.press("Enter");
    await expect(label(page)).toHaveText(`Amendment 1 · v${saved.base_version}`);
    await expect(amendButton(page)).toHaveCount(0);
    await expect(versionsButton(page)).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(marksIn(page)).toHaveCount(2);
    // Newest version first.
    await expect(marksIn(page).nth(0)).toContainText(/^Amendment 1 by .+ on .+The panel asked for it\.$/);
    await expect(marksIn(page).nth(1)).toContainText(/^Marked as final by .+ on .+Open at that time: .*Rationale/);
    await expect(versionsDialog(page)).not.toContainText(protocolFinal.rowBegun);
    await page.keyboard.press("Escape");
    await expect(versionsButton(page)).toBeFocused();
  });

  test("two managers open the dialog; one marks, the other is refused and sees the label", async ({ page, browser }) => {
    const seat = await savedProject(page, "final two", BASE);
    const other = await windowOf(browser, seat.projectId, REVIEWER_B_EMAIL, "manager");
    await choose(page, protocolFinal.markButton);
    await choose(other.page, protocolFinal.markButton);
    await expect(confirmMark(page)).toBeVisible();
    await expect(confirmMark(other.page)).toBeVisible();

    await confirmMark(page).click();
    await expect(label(page)).toHaveText(finalLabel(SAVED));
    await confirmMark(other.page).click();
    await expect(other.page.getByText(protocolFinal.changed)).toBeVisible();
    await expect(markDialog(other.page)).toHaveCount(0);
    await expect(label(other.page)).toHaveText(finalLabel(SAVED));
    await expect(versionsButton(other.page)).toBeFocused();
    expect((await storedVersions(seat)).marks).toHaveLength(1);
  });

  test("withdraw, mark again, and screening takes Withdraw away", async ({ page }) => {
    const seat = await savedProject(page, "final withdraw", BASE);
    await choose(page, protocolFinal.markButton);
    await confirmMark(page).click();
    await expect(label(page)).toBeVisible();
    await choose(page, protocolFinal.withdrawButton);
    await confirmWithdraw(page).click();
    await expect(page.getByText(protocolFinal.withdrawn)).toBeVisible();
    await expect(label(page)).toHaveCount(0);
    await expect(markButton(page)).toBeVisible();

    await choose(page, protocolFinal.markButton);
    await confirmMark(page).click();
    await expect(label(page)).toBeVisible();
    expect(await menuOf(page)).toContain(protocolFinal.withdrawButton);

    // Who decides is stored while this page still offers to withdraw: the server says why it stays.
    await choose(page, protocolFinal.withdrawButton);
    await beginScreening(seat);
    await confirmWithdraw(page).click();
    await expect(page.getByText(protocolFinal.begun)).toBeVisible();
    await expect(withdrawDialog(page)).toHaveCount(0);
    // More actions went with Withdraw: the focus goes to Versions.
    await expect(versionsButton(page)).toBeFocused();
    await page.reload();
    await expect(label(page)).toHaveText(finalLabel(SAVED), { timeout: 30_000 });
    await expectOnlyExports(page);

    await versionsButton(page).click();
    await expect(marksIn(page)).toHaveText([/^Marked as final by /, /^Final mark withdrawn by /, /^Marked as final by /]);
  });

  test("a reviewer sees the label and the marks, and no way to make one", async ({ page, browser }) => {
    const seat = await savedProject(page, "final reader", BASE);
    await mark(seat, "final");
    await saveFields(page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" });
    await openProtocolOf(seat);
    // What the manager is offered in this state, so that its absence below says something.
    await expect(amendButton(page)).toBeVisible();
    expect(await menuOf(page)).toContain(protocolFinal.withdrawButton);

    const { page: reader } = await windowOf(browser, seat.projectId, REVIEWER_C_EMAIL, "reviewer");
    await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
    await expect(label(reader)).toHaveText(finalLabel(SAVED, " · 1 change since"));
    await expect(label(reader)).toBeVisible();
    await expect(markButton(reader)).toHaveCount(0);
    await expect(amendButton(reader)).toHaveCount(0);
    await expectOnlyExports(reader);
    await versionsButton(reader).click();
    await expect(marksIn(reader)).toHaveText([/^Marked as final by /]);
  });

  test("against the previous API the page is that of before, and a draft and a save work", async ({ page }) => {
    const server = await draftRoute(page, { marks: false });
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("final previous"));
    const seat = { page, token, projectId };
    await openProtocol(page);
    await box(page).fill("telehealth diabetes");
    await draftButton(page).click();
    await expect.poll(() => server.posts.length).toBe(1);
    await finishDraft(page, server, token, projectId);
    await expect(title(page)).toHaveValue("Drafted title");
    await expect(markButton(page)).toHaveCount(0);

    // Final and changed since: the real API would put a label and a button here.
    await mark(seat, "final");
    await title(page).fill("Saved against the previous API");
    await saveOnPage(page);
    await page.reload();
    await expect(title(page)).toHaveValue("Saved against the previous API", { timeout: 30_000 });
    expect((await stored(seat)).marks!.final!.changed).toEqual(["review_title"]);
    await expect(label(page)).toHaveCount(0);
    await expect(markButton(page)).toHaveCount(0);
    await expect(amendButton(page)).toHaveCount(0);
    await expectOnlyExports(page);
    await versionsButton(page).click();
    await expect(versionsDialog(page).getByRole("list", { name: "Versions" })).toContainText("Edited");
    await expect(marksIn(page)).toHaveCount(0);
  });

  /** A has typed over the title, B saved it meanwhile, and A's amendment is refused. */
  async function refusedByAClash(seat: Seat, other: Seat): Promise<void> {
    const { page } = seat;
    await title(page).fill("A's title");
    await title(other.page).fill("B's title");
    await saveOnPage(other.page);

    await choose(page, protocolFinal.amendButton);
    await expect(amendDialog(page)).toContainText(protocolFinal.unsaved);
    await expect(changes(page)).not.toContainText("title");
    await reason(page).fill("Agreed with the panel.");
    await confirmAmend(page).click();
    await expect(page.getByText(protocolFinal.changed)).toBeVisible();
    await expect(amendDialog(page)).toHaveCount(0);
    await expect(loadLatest(page)).toBeFocused();
    await expect(clash(page).getByRole("group", { name: "Theirs" })).toContainText("B's title");
    await expect(clash(page).getByRole("group", { name: "Yours" })).toContainText("A's title");
    await expect(amendButton(page)).toBeDisabled();
    const now = await stored(seat);
    expect(now.document.review_title).toBe("B's title");
    expect(now.marks!.last, "nothing was recorded").toBe(1);
  }

  for (const way of ["Keep mine", "Load latest"] as const) {
    test(`an amendment refused over a field a colleague saved: ${way}, and their text is never lost`, async ({ page, browser }) => {
      const seat = await savedProject(page, "final clash", BASE);
      await mark(seat, "final");
      await saveFields(page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" });
      await openProtocolOf(seat);
      const other = await windowOf(browser, seat.projectId, REVIEWER_B_EMAIL, "manager");
      await refusedByAClash(seat, other);

      const mine = way === "Keep mine";
      await (mine ? keepMine(page) : loadLatest(page)).click();
      await expect(clash(page)).toHaveCount(0);
      await expect(title(page)).toHaveValue(mine ? "A's title" : "B's title");
      const theirs = await stored(seat);
      expect(theirs.document.review_title, "the choice alone stores nothing").toBe("B's title");

      await choose(page, protocolFinal.amendButton);
      await expect(reason(page)).toHaveValue("Agreed with the panel.");
      await expect(changes(page)).toContainText("B's title");
      await expect(changes(page)).not.toContainText("A's title");
      await expect(amendDialog(page).getByText(protocolFinal.unsaved)).toHaveCount(mine ? 1 : 0);
      await confirmAmend(page).click();
      await expect(amendDialog(page)).toHaveCount(0);
      await expect(label(page)).toHaveText(`Amendment 1 · v${theirs.base_version}`);
      const amended = await storedVersion(seat, theirs.base_version);
      expect(amended.document.review_title, "the amendment is of the stored text").toBe("B's title");
      const { marks } = await storedVersions(seat);
      expect(marks!.map(({ kind, version, reason: why }) => [kind, version, why])).toEqual([
        ["final", SAVED, null],
        ["amendment", theirs.base_version, "Agreed with the panel."],
      ]);

      if (mine) {
        await saveOnPage(page);
        const last = await stored(seat);
        expect(last.document.review_title).toBe("A's title");
        expect(last.base_version, "a version of its own, after theirs").toBe(theirs.base_version + 1);
        expect((await storedVersion(seat, theirs.base_version)).document.review_title).toBe("B's title");
      } else {
        await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      }
    });
  }

  for (const [where, width, touch] of [
    ["the bar", 1280, false],
    ["More actions", 360, false],
    // Versions is in the bar here, and what opens the dialogs is not.
    ["More actions, by touch", 460, true],
  ] as const) {
    test(`the focus after each way out of the three dialogs, opened from ${where} at ${width}px`, async ({ browser }) => {
      const page = touch ? await touchPage(browser, width, 800) : await browser.newPage({ viewport: { width, height: 800 } });
      made.windows.add(page.context());
      const seat = await savedProject(page, "final focus", BASE);
      const folded = width < 492;
      const opener = (button: Locator) => (folded ? more(page) : button);
      // Once it is done the button it came from is gone, and so is its item.
      const done = width < 440 ? more(page) : versionsButton(page);
      const waysBack = async (action: string, dialog: Locator, back: Locator) => {
        const leave: [string, () => Promise<void>][] = [
          ["Escape", () => page.keyboard.press("Escape")],
          ["Cancel", () => cancel(dialog).click()],
        ];
        // A question that is asked has no corner button.
        if (dialog !== withdraw) leave.push(["Close", () => dialog.getByRole("button", { name: "Close" }).click()]);
        for (const [name, go] of leave) {
          await choose(page, action);
          await expect(dialog).toBeVisible();
          await go();
          await expect(dialog).toHaveCount(0);
          await expect(back, `${action}: ${name}`).toBeFocused();
        }
      };
      const withdraw = withdrawDialog(page);
      await expect(markButton(page)).toBeVisible({ visible: !folded });

      await waysBack(protocolFinal.markButton, markDialog(page), opener(markButton(page)));
      await choose(page, protocolFinal.markButton);
      await markDialog(page).getByRole("button", { name: "Go to field Rationale", exact: true }).click();
      await expect(page.getByLabel("Rationale", { exact: true })).toBeFocused();
      await choose(page, protocolFinal.markButton);
      await confirmMark(page).click();
      await expect(markDialog(page)).toHaveCount(0);
      await expect(done).toBeFocused();

      await waysBack(protocolFinal.withdrawButton, withdraw, more(page));
      await choose(page, protocolFinal.withdrawButton);
      await confirmWithdraw(page).click();
      await expect(withdraw).toHaveCount(0);
      // At 1280 More actions held Withdraw alone, and is gone with it.
      await expect(folded ? more(page) : versionsButton(page)).toBeFocused();

      await mark(seat, "final");
      await saveFields(page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" });
      await openProtocolOf(seat);
      await waysBack(protocolFinal.amendButton, amendDialog(page), opener(amendButton(page)));
      await choose(page, protocolFinal.amendButton);
      await reason(page).fill("Agreed.");
      await reason(page).press("ControlOrMeta+Enter");
      await expect(amendDialog(page)).toHaveCount(0);
      await expect(done).toBeFocused();
      expect((await stored(seat)).marks!.final!.amendment).toBe(1);
    });
  }

  for (const size of [[360, 640], [740, 360]] as const) {
    test(`2,000 characters of reason at ${size.join("x")}: both buttons are reachable and the list is in view`, async ({ browser }) => {
      const seat = await touchProject(browser, [...size], "final reason", BASE);
      const { page } = seat;
      await mark(seat, "final");
      await saveFields(page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes", review_title: "Another title", review_rationale: "A reason." });
      await openProtocolOf(seat);
      await choose(page, protocolFinal.amendButton);
      await expect(changes(page).locator(":scope > li")).toHaveCount(3);
      expect(LONG_REASON).toHaveLength(2000);
      await reason(page).fill(LONG_REASON);
      await settled(page);
      await expectReachable(cancel(amendDialog(page)), "Cancel");
      await expectReachable(confirmAmend(page), "Record amendment");
      await expect(confirmAmend(page)).toBeEnabled();
      // What the window and every scroller around it leave of the list: a changed field's name and a line of it.
      const listed = await changes(page).evaluate((list) => {
        let { top, bottom } = list.getBoundingClientRect();
        for (let around = list.parentElement; around; around = around.parentElement) {
          if (getComputedStyle(around).overflowY === "visible") continue;
          const box = around.getBoundingClientRect();
          [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
        }
        return Math.min(bottom, window.innerHeight) - Math.max(top, 0);
      });
      expect(listed, "pixels of the list in view").toBeGreaterThan(40);
      await confirmAmend(page).click();
      await expect(amendDialog(page)).toHaveCount(0);
      expect((await storedVersions(seat)).marks!.at(-1)!.reason).toBe(LONG_REASON);
    });
  }

  test("by keyboard alone at 740x360, with more changes than the window holds: the list scrolls, then the reason and the footer", async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 360 });
    const seat = await savedProject(page, "final scroll", BASE);
    await mark(seat, "final");
    // Short enough to show whole: a "Show more" would be one more stop on the way to the reason.
    const texts = ["review_title", "condition_studied", "review_rationale", "review_context", "search_strategy", "protocol_metadata.review_question", "protocol_metadata.screening_plan", "protocol_metadata.rob_plan"];
    await saveFields(page, seat.token, seat.projectId, Object.fromEntries(texts.map((key) => [key, `Another text for ${key}.`])));
    await openProtocolOf(seat);

    await tabTo(page, amendButton(page));
    await page.keyboard.press("Enter");
    await expect(changes(page).locator(":scope > li")).toHaveCount(texts.length);
    await expect(changesRegion(page)).toBeFocused();
    expect(await changes(page).evaluate((list) => list.getBoundingClientRect().height), "a list longer than the window").toBeGreaterThan(360);
    const listTop = () => changes(page).evaluate((list) => Math.round(list.getBoundingClientRect().top));
    /** One key, and how far the list went up once it stands still. */
    const press = async (key: string): Promise<number> => {
      const from = await listTop();
      await page.keyboard.press(key);
      await expect.poll(async () => (await listTop()) !== from, { message: `${key} moves the list` }).toBe(true);
      let last = NaN;
      await expect.poll(async () => { const before = last; last = await listTop(); return last === before; }).toBe(true);
      return from - last;
    };
    const line = await press("ArrowDown");
    expect(line).toBeGreaterThan(0);
    expect(await press("PageDown"), "a page is more than a line").toBeGreaterThan(line);
    expect(await press("ArrowUp")).toBeLessThan(0);
    await expect(changesRegion(page)).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(reason(page)).toBeFocused();
    await expectReachable(reason(page), "the reason");
    await page.keyboard.type("Agreed.");
    for (const button of [cancel(amendDialog(page)), confirmAmend(page)]) {
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expectReachable(button, "the footer");
    }
    await page.keyboard.press("Enter");
    await expect(amendDialog(page)).toHaveCount(0);
    expect((await storedVersions(seat)).marks!.at(-1)!.reason).toBe("Agreed.");
  });

  test("a final protocol emptied by a restore: the start box says it is final, and it can be withdrawn there", async ({ page }) => {
    const seat = await savedProject(page, "final emptied", BASE);
    await mark(seat, "final");
    await openProtocolOf(seat);
    await versionsButton(page).click();
    // The starting point: every version before the first save is empty.
    await versionsDialog(page).getByRole("list", { name: "Versions" }).getByRole("listitem").last().getByRole("button").first().click();
    await versionsDialog(page).getByRole("button", { name: "Restore v1", exact: true }).click();
    await page.getByRole("dialog", { name: "Restore v1" }).getByRole("button", { name: "Restore v1", exact: true }).click();
    await expect.poll(async () => (await stored(seat)).is_empty).toBe(true);
    await page.reload();

    await expect(box(page)).toBeVisible({ timeout: 30_000 });
    const { changed } = (await stored(seat)).marks!.final!;
    expect(changed.length).toBeGreaterThan(1);
    await expect(label(page)).toHaveText(finalLabel(SAVED, ` · ${changed.length} changes since`));
    await expect(label(page)).toBeVisible();
    await expect(amendButton(page)).toBeEnabled();
    for (const scheme of ["light", "dark"] as const) {
      await setTheme(page, scheme);
      expect(await violations(page, PAGE), scheme).toEqual([]);
    }
    expect(await barFaults(page, { section: "Protocol" })).toEqual([]);
    expect(await menuOf(page), "no text to copy or export").toEqual([protocolFinal.withdrawButton]);

    await choose(page, protocolFinal.withdrawButton);
    await confirmWithdraw(page).click();
    await expect(withdrawDialog(page)).toHaveCount(0);
    await expect(label(page)).toHaveCount(0);
    await expect(amendButton(page)).toHaveCount(0);
    await expect(box(page)).toBeVisible();
    // Nothing is left for More actions to hold.
    await expect(more(page)).toBeHidden();
    await expect(versionsButton(page)).toBeFocused();
  });

  /** The states of the header, one after the other on one project, the page opened again in each. */
  const STATES: [name: string, text: RegExp | null, step: (seat: Seat) => Promise<unknown>][] = [
    ["not final", null, async () => undefined],
    ["final", finalLabel(SAVED), (seat) => mark(seat, "final")],
    ["final with changes", finalLabel(SAVED, " · 1 change since"), (seat) => saveFields(seat.page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" })],
    [
      "amended with changes",
      /^Amendment 1 · v3 · 1 change since$/,
      async (seat) => {
        await mark(seat, "amendment");
        await saveFields(seat.page, seat.token, seat.projectId, { condition_studied: "Type 1 diabetes" });
      },
    ],
  ];

  test("the header in its four states at 1024, 1280 and 1440, the sidebar open", async ({ page }) => {
    const seat = await savedProject(page, "final header", BASE);
    page.on("dialog", (dialog) => void dialog.accept());
    for (const [name, text, step] of STATES) {
      await step(seat);
      await page.setViewportSize({ width: 1440, height: 800 });
      await openProtocolOf(seat);
      for (const width of [1024, 1280, 1440]) {
        const where = `${name} at ${width}`;
        await page.setViewportSize({ width, height: 800 });
        await settled(page);
        const bar = await page.locator("header").evaluate((header) => header.getBoundingClientRect().width);
        expect(bar, `${where}: the sidebar is open`).toBeLessThan(width - 200);
        expect(await barFaults(page, { section: "Protocol" }), where).toEqual([]);
        const words = text !== null && width > 1024;
        await expect(label(page), where).toBeVisible({ visible: words });
        if (text && words) await expect(label(page), where).toHaveText(text);
        const listed = (await menuOf(page)).filter((item) => /^(Final|Amendment) /.test(item));
        expect(listed.map((item) => text!.test(item)), `${where}: the label is in the menu when the bar has no room`).toEqual(text && !words ? [true] : []);
      }
      await title(page).fill("Unsaved title");
      for (const width of [1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
        expect(await barFaults(page, { section: "Protocol" }), `${name} at ${width}, unsaved`).toEqual([]);
      }
    }
  });

  /** The bar at each width with something to save, which is when it is fullest: in the document, or in the Search view. */
  async function sweep(seat: Seat, widths: number[], name: string, labelled: boolean, view: "document" | "search" = "document"): Promise<void> {
    const { page } = seat;
    await openProtocolOf(seat);
    await title(page).fill("Unsaved title");
    if (view === "search") await goToSearchView(page);
    for (const width of widths) {
      const where = `${name}, a bar of ${width}px`;
      await setBarWidth(page, width);
      await expect(label(page), where).toBeVisible({ visible: labelled && width >= 988 });
      await expect(page.getByRole("button", { name: "Save", exact: true }), where).toBeVisible();
      // The page's name is whole; a project's long name beside it, from 800, may be cut.
      expect(await barFaults(page, width < 400 ? {} : { section: view === "search" ? "Search" : "Protocol" }), where).toEqual([]);
    }
  }

  test("the bar holds everything from 320 to 1600", async ({ page }) => {
    test.setTimeout(300_000);
    const seat = await savedProject(page, "final widths", BASE);
    page.on("dialog", (dialog) => void dialog.accept());
    const widths = [439, 440, 491, 492, 599, 600, 739, 740, 823, 824, 899, 900, 987, 988, 991, 992, 1119, 1120, 1343, 1344];
    for (let width = 320; width <= 1600; width += 40) widths.push(width);
    widths.sort((one, next) => next - one);
    for (const [name, text, step] of STATES) {
      await step(seat);
      await sweep(seat, widths, name, text !== null);
      if (name === "final with changes") await sweep(seat, widths, `${name}, in Search`, true, "search");
    }
    // The longest it gets: many versions, many changes.
    await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.version = 100;
      Object.assign(body.data.marks.final, { version: 100, amendment: 12, changed: body.data.needs.slice(0, 12).map((need: { key: string }) => need.key) });
      await route.fulfill({ response, json: body });
    });
    await openProtocolOf(seat);
    await expect(label(page)).toHaveText("Amendment 12 · v100 · 12 changes since");
    await sweep(seat, widths, "the longest label", true);
  });

  /** All that the protocol asks for but two: the review type, and the plan for risk of bias. */
  const NEARLY: Fields = {
    ...BASE,
    review_keywords: ["one", "two", "three"],
    "study_design.types": ["Randomised trials"],
    ...Object.fromEntries(["population", "index_models", "outcomes"].map((slot) => [`picots.${slot}.description`, "Described."])),
    review_rationale: "Written.",
    search_strategy: "Written.",
    ...Object.fromEntries(["screening_plan", "data_extraction_plan", "data_synthesis_strategy"].map((key) => [`protocol_metadata.${key}`, "Written."])),
    "protocol_metadata.databases": ["PubMed"],
  };

  for (const [left, fields] of [["2 left", NEARLY], ["13 left", BASE]] as const) {
    test(`the bar by touch, whose buttons are larger, with ${left}`, async ({ browser }) => {
      const seat = await touchProject(browser, [1280, 800], "final touch bar", fields);
      const { page } = seat;
      page.on("dialog", (dialog) => void dialog.accept());
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a coarse pointer").toBe(true);
      for (const [name, text, step] of STATES) {
        await step(seat);
        await sweep(seat, [1120, 988, 740, 739, 600], name, text !== null);
        // At the narrowest of them, so at all.
        await expect(page.locator("#protocol-missing-total")).toHaveText(left);
        await expect(page.locator("#protocol-missing-total")).toBeVisible();
      }
    });
  }

  test("a phone in light and dark: the header, the three dialogs and the versions fit, 44px targets, axe", async ({ browser }) => {
    test.setTimeout(180_000);
    const seat = await touchProject(browser, [360, 740], "final phone", { ...BASE, review_title: LONG_WORD });
    const { page } = seat;
    page.on("dialog", (dialog) => void dialog.accept());
    // A dialog's body is one more scroller of the kind the project view has.
    const both = async (where: string, roots: string[], views = roots === DIALOG ? 2 : 1) => {
      for (const scheme of ["light", "dark"] as const) {
        await setTheme(page, scheme);
        await expectFitsPhone(page, `${where}, ${scheme}`, roots, views);
        expect(await violations(page, roots), `${where}, ${scheme}`).toEqual([]);
      }
    };
    const menu = async (where: string, holds: string | RegExp) => {
      await more(page).click();
      await expect(menuItems(page).filter({ hasText: holds })).toBeVisible();
      await both(`${where}: the menu`, MENU);
      await page.keyboard.press("Escape");
      await expect(menuItems(page)).toHaveCount(0);
    };

    await both("not final", PAGE);
    expect(await barFaults(page, { wholeCrumbs: true })).toEqual([]);
    await menu("not final", protocolFinal.markButton);
    await title(page).fill(`${LONG_WORD} again`);
    await choose(page, protocolFinal.markButton);
    await expect(markDialog(page)).toContainText(protocolFinal.unsaved);
    await markDialog(page).getByRole("button", { name: /^Registration fields still open/ }).click();
    await both("the mark dialog", DIALOG);
    await confirmMark(page).click();
    await expect(markDialog(page)).toHaveCount(0);
    await saveOnPage(page);

    await both("final with changes", PAGE);
    expect(await barFaults(page, { wholeCrumbs: true })).toEqual([]);
    await menu("final with changes", finalLabel(SAVED, " · 1 change since"));
    await choose(page, protocolFinal.withdrawButton);
    await both("the withdraw dialog", ALERT);
    await cancel(withdrawDialog(page)).click();
    await choose(page, protocolFinal.amendButton);
    await expect(changes(page)).toBeVisible();
    await reason(page).fill(`${LONG_REASON}!`);
    await expect(amendDialog(page)).toContainText(protocolFinal.reasonTooLong);
    await both("the amend dialog, the reason too long", DIALOG);
    await reason(page).fill(`${LONG_WORD} ${LONG_WORD}`);
    await both("the amend dialog", DIALOG);
    await confirmAmend(page).click();
    await expect(amendDialog(page)).toHaveCount(0);

    await choose(page, (await menuOf(page)).find((item) => item.startsWith("Versions"))!);
    await expect(marksIn(page)).toHaveCount(2);
    await both("the versions", DIALOG);
    await page.keyboard.press("Escape");

    // Record amendment and Save at once, on the larger phones: the page's name stays whole.
    await saveFields(page, seat.token, seat.projectId, { condition_studied: "Type 2 diabetes" });
    await openProtocolOf(seat);
    await title(page).fill("Unsaved title");
    for (const width of [390, 430, 492]) {
      await page.setViewportSize({ width, height: 740 });
      expect(await barFaults(page, { wholeCrumbs: true }), `the bar at ${width}px`).toEqual([]);
      await expect(amendButton(page), `${width}px`).toBeVisible({ visible: width >= 492 });
    }
  });
});
