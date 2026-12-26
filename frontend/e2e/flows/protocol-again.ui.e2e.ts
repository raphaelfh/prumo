/**
 * "Try another question" in a real browser: the author of the last idea draft asks for other
 * questions, drafts again from one, or from their own words; a failed suggestion, a used-up limit, a
 * redraw that screening refused, an unsaved edit meanwhile, the previous API, a phone, both themes,
 * and what only a browser can measure (where the focus is, what the opening panel moves). No model
 * runs: the draft route is answered here, what a draft would write goes in through the real protocol
 * save, and the read says the AI wrote it. What a redraw replaces is proven on Postgres, not here.
 * Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { protocolAgain } from "../../lib/copy/protocolAgain";
import { protocolAsk } from "../../lib/copy/protocolAsk";
import { loginViaUi } from "../_fixtures/auth";
import {
  box,
  CANDIDATES,
  doneLine,
  draftButton,
  draftRoute,
  type Fields,
  finishDraft,
  finishRedraw,
  LONG_CANDIDATES,
  openProtocol,
  PAGE,
  saveFields,
  setTheme,
  tabTo,
  violations,
} from "../_fixtures/draft-route";
import { createProject, removeMade, uniqueName } from "../_fixtures/new-project";
import { expectFitsPhone, pastTheEdges, settled, touchPage } from "../_fixtures/phone";

const IDEA = "telehealth diabetes";
const NEW_IDEA = "telehealth for adults with type 2 diabetes in rural areas";
const FIRST_QUESTION = "Does telehealth help people with diabetes?";
const FIRST: Fields = {
  review_title: "Drafted title",
  "protocol_metadata.review_question": FIRST_QUESTION,
  condition_studied: "Diabetes",
};
const REDRAWN: Fields = {
  "protocol_metadata.review_question": CANDIDATES[1].question,
  condition_studied: "Diabetes in adults",
};
/** Ten fields a person could have written. */
const TEN: Fields = {
  review_title: "A title of my own",
  review_rationale: "My own reason.",
  review_context: "My own context.",
  search_strategy: "My own search.",
  "protocol_metadata.check_similar": "Checked.",
  "protocol_metadata.screening_plan": "Two people.",
  "protocol_metadata.data_extraction_plan": "A form.",
  "protocol_metadata.rob_plan": "RoB 2.",
  "protocol_metadata.funding": "None.",
  "protocol_metadata.organisational_affiliation": "A university.",
};

test.afterEach(removeMade);

type Server = Awaited<ReturnType<typeof draftRoute>>;

const link = (page: Page): Locator => page.getByRole("button", { name: protocolAgain.link });
const ideaBox = (page: Page): Locator => page.getByLabel(protocolAgain.idea, { exact: true });
const suggestButton = (page: Page): Locator => page.getByRole("button", { name: protocolAgain.suggest });
const retryButton = (page: Page): Locator => page.getByRole("button", { name: protocolAgain.retry });
const ownWords = (page: Page): Locator => page.getByRole("button", { name: protocolAgain.ownWords });
const close = (page: Page): Locator => page.getByRole("button", { name: protocolAgain.close, exact: true });
const change = (page: Page): Locator => page.getByRole("button", { name: protocolAsk.change });
const back = (page: Page): Locator => page.getByRole("button", { name: protocolAsk.back });
const waiting = (page: Page): Locator => page.getByRole("status").filter({ hasText: protocolAgain.waiting });
const suggestionsTitle = (page: Page): Locator => page.getByRole("heading", { name: protocolAgain.title });
const cards = (page: Page): Locator => page.getByRole("list", { name: protocolAgain.title }).locator(":scope > li");
const draftFrom = (page: Page, index: number): Locator => cards(page).nth(index).getByRole("button", { name: protocolAsk.draftFrom });
const redrawing = (page: Page): Locator => page.getByRole("status").filter({ hasText: protocolAgain.runningRedraw });
const said = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text });
const question = (page: Page): Locator => page.getByLabel("Review question", { exact: true });
const title = (page: Page): Locator => page.getByLabel("Title", { exact: true });
const condition = (page: Page): Locator => page.getByLabel("Condition", { exact: true });
const saveButton = (page: Page): Locator => page.getByRole("button", { name: "Save", exact: true });
const copyIt = (page: Page): Locator => page.getByRole("button", { name: "Copy it" });
/** The bar's Save asks for a note; its dialog saves. */
async function save(page: Page): Promise<void> {
  await saveButton(page).click();
  await page.getByRole("dialog", { name: "Save changes" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveButton(page)).toHaveCount(0);
}
/** As when the person comes back to the tab: the page reads the draft again. */
const comeBack = (page: Page): Promise<boolean> => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

/** A project whose protocol an idea draft wrote, then `mine` by a person, opened on its page. */
async function drafted(page: Page, label: string, server: Server, mine: Fields = {}) {
  const token = await loginViaUi(page);
  const projectId = await createProject(page, uniqueName(label));
  Object.assign(server.written, FIRST);
  let version = await saveFields(page, token, projectId, FIRST);
  if (Object.keys(mine).length > 0) version = await saveFields(page, token, projectId, mine);
  server.offer(IDEA, version, Object.keys(FIRST));
  await page.goto(`/projects/${projectId}?tab=protocol`);
  await expect(link(page)).toBeVisible({ timeout: 30_000 });
  return { token, projectId };
}

/** The panel opened and the questions on offer. */
async function suggest(page: Page, server: Server, candidates = CANDIDATES): Promise<void> {
  await link(page).click();
  await suggestButton(page).click();
  await expect(waiting(page)).toBeVisible();
  server.suggested(candidates);
  await expect(cards(page)).toHaveCount(candidates.length);
}

/** Where the scroller that holds `element` stands, and where the element is in the window. */
const standing = (element: Locator) =>
  element.evaluate((node) => {
    let scroller = node.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    return { scrolled: scroller?.scrollTop ?? 0, top: Math.round(node.getBoundingClientRect().top) };
  });

test.describe("Try another question", () => {
  test.use({ actionTimeout: 10_000 });

  test("by keyboard alone: suggest, reload, draft from the second question, and go to a kept field", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    const { token, projectId } = await drafted(page, "again keyboard", server, { review_rationale: "My own reason." });
    const offered = server.state.again!.draft_id;
    await expect(link(page)).toHaveAttribute("aria-expanded", "false");
    await tabTo(page, link(page));
    await settled(page);
    const before = { link: await standing(link(page)), next: await standing(condition(page)) };
    await page.keyboard.press("Enter");
    await expect(ideaBox(page)).toHaveValue(IDEA);
    await settled(page);
    // It opens where it stands: the link does not move, and what follows goes down.
    expect(await standing(link(page))).toEqual(before.link);
    expect((await standing(condition(page))).top).toBeGreaterThan(before.next.top + 100);
    await expect(link(page)).toBeFocused();
    await tabTo(page, close(page));
    await page.keyboard.press("Enter");
    await expect(ideaBox(page)).toHaveCount(0);
    await expect(link(page)).toBeFocused();

    await page.keyboard.press("Enter");
    await tabTo(page, ideaBox(page));
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(NEW_IDEA);
    await tabTo(page, suggestButton(page));
    await page.keyboard.press("Enter");
    await expect(waiting(page)).toBeFocused();
    expect(server.posts).toEqual([{ text: NEW_IDEA, request_id: server.posts[0].request_id, kind: "suggest", again: offered }]);

    server.suggested(CANDIDATES);
    await expect(suggestionsTitle(page)).toBeFocused();
    await expect(cards(page).locator(":scope > :is(h3, h4)")).toHaveText(CANDIDATES.map((candidate) => candidate.question));
    const suggestion = server.state.again!.ask!.draft_id;
    await page.reload();
    await expect(cards(page).locator(":scope > :is(h3, h4)")).toHaveText(CANDIDATES.map((candidate) => candidate.question));
    await expect(page.getByText(NEW_IDEA, { exact: true })).toBeVisible();
    expect(server.posts).toHaveLength(1);

    await tabTo(page, draftFrom(page, 1));
    await page.keyboard.press("Enter");
    await expect(redrawing(page)).toBeFocused();
    await expect(link(page)).toHaveCount(0);
    expect(server.posts[1]).toEqual({ request_id: server.posts[1].request_id, choice: { draft_id: suggestion, index: 1 }, again: offered });

    await finishRedraw(page, server, token, projectId, REDRAWN, ["review_rationale"]);
    await expect(page.getByRole("status").filter({ hasText: "Drafted with AI: 2 fields." })).toBeFocused();
    await expect(question(page)).toHaveValue(CANDIDATES[1].question);
    await expect(page.getByRole("list", { name: protocolAgain.kept }).getByRole("listitem")).toHaveText(["Rationale"]);
    await expect(link(page)).toHaveAttribute("aria-expanded", "false");
    await tabTo(page, page.getByRole("button", { name: "Rationale", exact: true }));
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Rationale", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Rationale", { exact: true })).toBeInViewport();
  });

  test("a failed suggestion, then a used-up limit with its time, and a draft from my own words", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    const { token, projectId } = await drafted(page, "again failed", server);
    const offered = server.state.again!.draft_id;
    await link(page).click();
    await expect(ownWords(page)).toHaveCount(0);
    await suggestButton(page).click();
    await expect(waiting(page)).toBeFocused();

    server.failAgain("TIMEOUT");
    await expect(said(page, "The AI took too long.")).toBeFocused();
    await expect(retryButton(page)).toBeEnabled();
    await expect(ownWords(page)).toBeEnabled();
    await expect(page.getByText(protocolAgain.ownWordsNote)).toBeVisible();
    await expect(question(page)).toHaveValue(FIRST_QUESTION);

    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    server.state.again!.questions_until = until;
    server.refuse = { status: 429, code: "PROTOCOL_QUESTION_LIMIT", details: { limit_until: until } };
    await retryButton(page).click();
    const limit = said(page, "You have used today's question suggestions. The next is free");
    await expect(limit).toBeFocused();
    await expect(limit).toContainText(/\d{1,2}:\d{2}/);
    await expect(retryButton(page)).toHaveCount(0);
    await expect(suggestButton(page)).toHaveCount(0);

    const posted = server.posts.length;
    await ownWords(page).click();
    await expect(redrawing(page)).toBeFocused();
    expect(server.posts.slice(posted)).toEqual([{ text: IDEA, request_id: server.posts[posted].request_id, kind: "draft", again: offered }]);
    await finishRedraw(page, server, token, projectId, REDRAWN);
    await expect(doneLine(page)).toBeFocused();
    await expect(question(page)).toHaveValue(CANDIDATES[1].question);
  });

  test("a redraw that screening refused leaves the old text and says why", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again screening", server);
    await suggest(page, server);
    await draftFrom(page, 0).click();
    await expect(redrawing(page)).toBeFocused();

    server.endOffer("SCREENING_BEGUN");
    const reason = page.getByText(`${protocolAgain.failedScreeningBegun} Your text is kept.`, { exact: true });
    await expect(reason).toBeFocused();
    await expect(question(page)).toHaveValue(FIRST_QUESTION);
    await expect(link(page)).toHaveCount(0);
    await expect(copyIt(page)).toBeVisible();
  });

  test("an unsaved title is still there when a redraw lands, and saves", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    const { token, projectId } = await drafted(page, "again unsaved", server);
    await suggest(page, server);
    await draftFrom(page, 1).click();
    await expect(redrawing(page)).toBeVisible();
    await title(page).fill("Typed while it ran");

    // The redraw leaves the title, as it does one a person holds.
    await finishRedraw(page, server, token, projectId, REDRAWN);
    // With unsaved edits the page takes no new read: it says the draft is in, and takes nothing.
    await expect(page.getByText("The draft is in. Save or discard your edits to see it.")).toBeVisible();
    await expect(title(page)).toHaveValue("Typed while it ran");
    await expect(title(page)).toBeFocused();
    await save(page);
    await expect(question(page)).toHaveValue(CANDIDATES[1].question);
    await expect(title(page)).toHaveValue("Typed while it ran");
    await page.reload();
    await expect(title(page)).toHaveValue("Typed while it ran", { timeout: 30_000 });
    await expect(question(page)).toHaveValue(CANDIDATES[1].question);
  });

  test("against the previous API there is no link, and a draft and a save work", async ({ page }) => {
    // It asks which question is meant, and offers no other afterwards: its state has no `again`.
    const server = await draftRoute(page, { asks: true });
    const token = await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("again previous"));
    await openProtocol(page);
    await box(page).fill(IDEA);
    await draftButton(page).click();
    await expect(page.getByRole("status").filter({ hasText: protocolAsk.reading })).toBeVisible();
    expect(server.posts.map((post) => Object.keys(post).sort())).toEqual([["kind", "request_id", "text"]]);
    await finishDraft(page, server, token, projectId, FIRST);
    await expect(question(page)).toHaveValue(FIRST_QUESTION);
    // The AI's, so only the missing offer keeps the link away.
    await expect(page.locator("#protocol-protocol_metadata-review_question")).toHaveAccessibleDescription(/AI/);
    await expect(link(page)).toHaveCount(0);
    await title(page).fill("Saved against the previous API");
    await save(page);
    await page.reload();
    await expect(title(page)).toHaveValue("Saved against the previous API", { timeout: 30_000 });
    await expect(link(page)).toHaveCount(0);
    expect(server.posts).toHaveLength(1);
  });

  test("what was typed when the offer ends after a suggestion is on screen, once", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again typed", server);
    await suggest(page, server);
    await change(page).click();
    await expect(ideaBox(page)).toBeFocused();
    await ideaBox(page).fill(NEW_IDEA);

    // Screening begins: the offer ends, and the server gives the suggestion's old idea back.
    server.end({ input_text: IDEA });
    server.state.again = null;
    await comeBack(page);
    await expect(link(page)).toHaveCount(0);
    await expect(question(page)).toBeFocused();
    await expect(copyIt(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Dismiss" })).toHaveCount(1);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await copyIt(page).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(NEW_IDEA);
    await page.getByRole("button", { name: "Dismiss" }).click();
    // Dismissed stays dismissed after the server is read again. That read brings a colleague's draft
    // to draw, with mine still kept behind it: once its line is there, the page has drawn the read.
    const mine = server.state.draft!;
    const theirs = { ...mine, id: crypto.randomUUID(), mine: false, status: "running" as const, kind: "draft" as const, input_text: null };
    server.state = { ...server.state, draft: theirs, kept: mine };
    await comeBack(page);
    await expect(said(page, "The AI is drafting the empty fields.")).toBeVisible();
    await expect(copyIt(page)).toHaveCount(0);
  });

  test("Back from Change my idea shows the questions again and keeps what was typed", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again back", server);
    await suggest(page, server);
    await change(page).click();
    await ideaBox(page).fill(NEW_IDEA);
    await tabTo(page, back(page));
    await page.keyboard.press("Enter");
    await expect(suggestionsTitle(page)).toBeFocused();
    await expect(cards(page)).toHaveCount(3);
    await change(page).click();
    await expect(ideaBox(page)).toHaveValue(NEW_IDEA);
    expect(server.posts).toHaveLength(1);
  });

  test("when the panel goes from under the focus, the focus goes to the running line, else the question", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again focus", server);
    await suggest(page, server);
    const offer = server.state.again;
    const asked = server.state.draft!;

    await draftFrom(page, 0).focus();
    server.state.draft = { ...asked, id: crypto.randomUUID(), request_id: null, mine: false, kind: "draft", status: "running" };
    server.state.again = null;
    await comeBack(page);
    await expect(page.getByRole("status").filter({ hasText: "The AI is drafting the empty fields." })).toBeFocused();

    server.state.draft = asked;
    server.state.again = offer;
    await page.reload();
    await expect(cards(page)).toHaveCount(3);
    await close(page).focus();
    server.state.again = null;
    await comeBack(page);
    await expect(link(page)).toHaveCount(0);
    await expect(question(page)).toBeFocused();
  });

  for (const { name, width, height } of [
    { name: "360px", width: 360, height: 740 },
    { name: "wide", width: 1440, height: 900 },
  ]) {
    test(`${name}, touch, light and dark: the form, the questions, the failure and the kept fields`, async ({ browser }) => {
      test.slow();
      const page = await touchPage(browser, width, height);
      const server = await draftRoute(page, { asks: true });
      const { token, projectId } = await drafted(page, `again fits ${name}`, server, TEN);
      const look = async (state: string) => {
        for (const scheme of ["light", "dark"] as const) {
          await setTheme(page, scheme);
          await expectFitsPhone(page, `${name} ${state}, ${scheme}`, PAGE);
          expect(await pastTheEdges(page), `${name} ${state}, ${scheme}: past the window`).toEqual([]);
          expect(await violations(page, PAGE), `${name} ${state}, ${scheme}`).toEqual([]);
        }
        await setTheme(page, "light");
      };
      expect(await link(page).evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe("underline");
      await look("link closed");
      await link(page).click();
      await expect(ideaBox(page)).toBeVisible();
      await look("form");
      // On a line of its own, Close starts where the field does.
      const edge = (element: Locator) =>
        element.evaluate((node) => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return Math.round(node.tagName === "BUTTON" ? text.getBoundingClientRect().left : node.getBoundingClientRect().left);
        });
      expect(Math.abs((await edge(close(page))) - (await edge(ideaBox(page)))), "Close against the field's edge").toBeLessThanOrEqual(1);
      await suggestButton(page).click();
      await expect(waiting(page)).toBeVisible();
      await look("waiting");
      server.suggested(CANDIDATES);
      await expect(cards(page)).toHaveCount(3);
      await look("questions");
      await change(page).click();
      await expect(back(page)).toBeVisible();
      await look("changing the idea");
      await back(page).click();

      await draftFrom(page, 0).click();
      await expect(redrawing(page)).toBeVisible();
      server.failAgain("TIMEOUT");
      await expect(said(page, "The AI took too long.")).toHaveText(`The AI took too long. ${protocolAgain.nothingChanged}`);
      await expect(cards(page)).toHaveCount(3);
      await look("failed redraw");

      await draftFrom(page, 1).click();
      await expect(redrawing(page)).toBeVisible();
      await finishRedraw(page, server, token, projectId, REDRAWN, Object.keys(TEN));
      // Said once, then the names, which wrap: far shorter than a sentence under each.
      const list = page.getByRole("list", { name: protocolAgain.keptMany });
      await expect(list.getByRole("listitem")).toHaveCount(Object.keys(TEN).length);
      await expect(page.getByText(protocolAgain.keptMany, { exact: true })).toHaveCount(1);
      expect(await list.evaluate((element) => element.clientHeight)).toBeLessThanOrEqual(height * 0.3 + 1);
      expect(await list.getByRole("button").first().evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe("underline");
      // The document keeps room under the list: more than the section strip and a 44px row.
      const room = await page.locator("main main").evaluate((element) => Math.min(element.getBoundingClientRect().bottom, window.innerHeight) - element.getBoundingClientRect().top);
      expect(room, "height left to the document").toBeGreaterThanOrEqual(120);
      await look("kept fields");
    });
  }

  test("360px: long words and three 400-character questions stay inside the page", async ({ browser }) => {
    const page = await touchPage(browser, 360, 740);
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again long", server);
    expect(LONG_CANDIDATES.map((candidate) => candidate.question.length)).toEqual([400, 400, 400]);
    await suggest(page, server, LONG_CANDIDATES);
    for (let index = 0; index < 3; index++) await cards(page).nth(index).getByRole("button", { name: protocolAsk.lookFor }).click();
    await expectFitsPhone(page, "long suggestions", PAGE);
    expect(await pastTheEdges(page)).toEqual([]);
  });

  test("740x360, touch: each control of the open questions can be brought whole into sight", async ({ browser }) => {
    const page = await touchPage(browser, 740, 360);
    const server = await draftRoute(page, { asks: true });
    await drafted(page, "again short", server);
    await suggest(page, server);
    for (const target of [draftFrom(page, 0), draftFrom(page, 2), page.getByRole("button", { name: protocolAsk.ownWords }), close(page)]) {
      await tabTo(page, target);
      await expect(target).toBeInViewport({ ratio: 1 });
    }
    await expectFitsPhone(page, "short, questions", PAGE);
    expect(await pastTheEdges(page)).toEqual([]);
  });
});
