/**
 * "Which of these do you mean?" in a real browser: an idea that is vague ends with questions, and a
 * draft goes on from the one chosen, in the start box and above the document; a failed choice, the
 * previous API, a phone, both themes, and what only a browser can measure (the cut idea, the panel
 * that scrolls, where the focus is). No model runs: the draft route is answered here, and what a
 * draft would write goes in through the real protocol save. Every test makes its own project.
 *
 * Runs in `local-ui`.
 */
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { protocolAsk } from "../../lib/copy/protocolAsk";
import { loginViaUi } from "../_fixtures/auth";
import {
  box,
  type Candidate,
  doneLine,
  draftButton,
  DRAFTED,
  draftRoute,
  finishDraft,
  openProtocol,
  PAGE,
  setTheme,
  tabTo,
  violations,
  waitLine,
} from "../_fixtures/draft-route";
import { loadE2EEnv } from "../_fixtures/env";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { expectFitsPhone, settled } from "../_fixtures/phone";

const IDEA = "telehealth diabetes";
const OWN_IDEA = "telehealth for adults with type 2 diabetes in rural areas";
const TOO_LONG_FAILURE = "The AI took too long. Your text is kept. You can start over.";

const CANDIDATES: Candidate[] = [
  {
    question: "In adults with type 2 diabetes, does telehealth lower HbA1c more than usual care?",
    review_type: "interventional",
    condition: "type 2 diabetes",
    keywords: ["telehealth", "telemedicine"],
    choose_if: "whether remote care works better than clinic visits.",
    assumes: "that trials comparing the two exist.",
  },
  {
    question: "How do adults with diabetes experience care delivered at a distance?",
    review_type: "qualitative",
    condition: "diabetes",
    keywords: ["telehealth", "patient experience"],
    choose_if: "what people find hard or helpful about it.",
    assumes: "that interview studies were published.",
  },
  {
    question: "What has been studied about telehealth for diabetes, and where are the gaps?",
    review_type: "scoping",
    condition: "diabetes",
    keywords: ["telehealth"],
    choose_if: "a map of the field before narrowing it.",
    assumes: "that the field is broad and mixed.",
  },
];

/** A 400-character question, and words no line can hold. */
const LONG_WORD = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(4);
const LONG_CANDIDATES: Candidate[] = CANDIDATES.map((candidate, index) => ({
  ...candidate,
  question: `${index + 1} ${LONG_WORD} ${"does remote monitoring change outcomes for adults ".repeat(8)}`.slice(0, 399) + "?",
  condition: LONG_WORD,
  keywords: [LONG_WORD, "telehealth"],
  choose_if: `${LONG_WORD} matters to you.`,
  assumes: `that ${LONG_WORD} was measured.`,
}));
const LONG_IDEA = `${LONG_WORD} ${"telehealth for diabetes in rural areas, followed for a year. ".repeat(10)}`.trim();
/** Under three lines when wide and over three on a phone, with room to spare: each system draws its own font. */
const MIDDLING_IDEA =
  "telehealth for adults with type 2 diabetes who live far from a clinic, compared with the usual visits to a nurse, over a year of follow up, in public services where the state pays for every visit";

test.afterEach(removeMade);

const questions = (page: Page): Locator => page.getByRole("heading", { name: protocolAsk.title });
const readingLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: protocolAsk.reading });
const waitingLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: protocolAsk.waiting });
const failure = (page: Page): Locator => page.getByRole("status").filter({ hasText: TOO_LONG_FAILURE });
const runningLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "The AI is drafting the empty fields." });
/** The questions only: each holds a list of links of its own. */
const cards = (page: Page): Locator => page.getByRole("list", { name: protocolAsk.title }).locator(":scope > li");
const draftFrom = (page: Page, index: number): Locator => cards(page).nth(index).getByRole("button", { name: protocolAsk.draftFrom });
/** The fold that holds one question's search terms and links. */
const reviews = (page: Page, index: number): Locator => cards(page).nth(index).getByRole("button", { name: protocolAsk.lookFor });
const see = (page: Page): Locator => page.getByRole("button", { name: protocolAsk.see });
const hide = (page: Page): Locator => page.getByRole("button", { name: protocolAsk.hide });
const byHand = (page: Page): Locator => page.getByRole("button", { name: "Fill it in myself" });
const title = (page: Page): Locator => page.getByLabel("Title", { exact: true });

async function expectCandidates(page: Page, candidates: Candidate[]): Promise<void> {
  await expect(cards(page)).toHaveCount(candidates.length);
  await expect(cards(page).locator(":scope > :is(h3, h4)")).toHaveText(candidates.map((candidate) => candidate.question));
}

/** A project of its own, on its empty protocol. */
async function emptyProtocol(page: Page, label: string) {
  const token = await loginViaUi(page);
  const projectId = await createProject(page, uniqueName(label));
  await openProtocol(page);
  return { token, projectId };
}

/** Opens every question's reviews, so that what they hold can be measured. */
async function openReviews(page: Page, count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    await reviews(page, index).click();
    await expect(reviews(page, index)).toHaveAttribute("aria-expanded", "true");
  }
}

async function send(page: Page, idea: string): Promise<void> {
  await box(page).fill(idea);
  await draftButton(page).click();
}

/** A touch window: `pointer: coarse` matches in it, whatever its size. */
async function touchPage(browser: Browser, width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl, viewport: { width, height }, isMobile: true, hasTouch: true });
  made.windows.add(context);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return page;
}

/** What reaches past the right or left edge of the window inside `main`: a scroller would hide it from the page's width. */
async function pastTheEdges(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("main *")]
      // The section strip scrolls sideways on purpose.
      .filter((element) => !element.closest("nav"))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 1 && (rect.left < -0.5 || rect.right > window.innerWidth + 0.5);
      })
      .map((element) => `${element.tagName} ${(element.textContent ?? "").slice(0, 30)}`)
      .slice(0, 5),
  );
}

/** The panel the questions open in, above the document: its height against the window, and what it scrolls. */
async function panelOf(page: Page): Promise<Locator> {
  const id = await hide(page).getAttribute("aria-controls");
  expect(id).toBeTruthy();
  return page.locator(`[id="${id}"]`);
}

/** Whether the element stands whole inside its panel. */
async function insidePanel(panel: Locator, element: Locator): Promise<boolean> {
  const outer = (await panel.boundingBox())!;
  const inner = (await element.boundingBox())!;
  return inner.y >= outer.y - 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
}

/** The questions seeded, the document opened by hand, and the line above it closed. */
async function documentWithQuestions(page: Page, idea: string, candidates: Candidate[], label: string) {
  const server = await draftRoute(page, { asks: true });
  server.seed(idea, candidates);
  const token = await loginViaUi(page);
  const projectId = await createProject(page, uniqueName(label));
  await page.goto(`/projects/${projectId}?tab=protocol`);
  await expect(questions(page)).toBeVisible({ timeout: 30_000 });
  await byHand(page).click();
  await expect(see(page)).toBeVisible();
  return { server, token, projectId };
}

test.describe("Which question do you mean", () => {
  test.use({ actionTimeout: 10_000 });

  test("an idea is read, asked about, and drafted from the second question, by keyboard alone", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    const { token, projectId } = await emptyProtocol(page, "ask keyboard");
    await tabTo(page, box(page));
    await page.keyboard.type(IDEA);
    await tabTo(page, draftButton(page));
    await page.keyboard.press("Enter");
    await expect(readingLine(page)).toBeFocused();
    expect(server.posts).toEqual([{ text: IDEA, request_id: server.posts[0].request_id, kind: "ask" }]);

    server.ask(CANDIDATES);
    await expect(questions(page)).toBeFocused();
    await expectCandidates(page, CANDIDATES);
    await expect(box(page)).toHaveCount(0);
    // The server has the idea: a reload asks nothing, and shows the same.
    await page.reload();
    await expect(questions(page)).toBeVisible();
    await expectCandidates(page, CANDIDATES);
    await expect(page.getByText(IDEA, { exact: true })).toBeVisible();
    expect(server.posts).toHaveLength(1);

    const asked = server.state.draft!.id;
    await tabTo(page, draftFrom(page, 1));
    await page.keyboard.press("Enter");
    await expect(waitLine(page)).toBeFocused();
    expect(server.posts[1]).toEqual({ request_id: server.posts[1].request_id, choice: { draft_id: asked, index: 1 } });
    expect(server.posts[1].request_id).not.toBe(server.posts[0].request_id);

    await finishDraft(page, server, token, projectId);
    await expect(doneLine(page)).toBeFocused();
    await expect(title(page)).toHaveValue(DRAFTED.review_title);
    await expect(page.getByLabel("Condition", { exact: true })).toHaveValue(DRAFTED.condition_studied);
    expect(server.posts).toHaveLength(2);
  });

  test("change my idea and send it again; then the AI drafts from my own words", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    const { token, projectId } = await emptyProtocol(page, "ask change");
    await send(page, IDEA);
    await expect(readingLine(page)).toBeVisible();
    server.ask(CANDIDATES);
    await expect(questions(page)).toBeVisible();

    await page.getByRole("button", { name: protocolAsk.change }).click();
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue(IDEA);
    await page.getByRole("button", { name: protocolAsk.back }).click();
    await expect(questions(page)).toBeFocused();
    await page.getByRole("button", { name: protocolAsk.change }).click();
    await send(page, OWN_IDEA);
    await expect(readingLine(page)).toBeFocused();
    server.ask(CANDIDATES);
    await expect(questions(page)).toBeVisible();
    await expect(page.getByText(OWN_IDEA, { exact: true })).toBeVisible();

    await page.getByRole("button", { name: protocolAsk.ownWords }).click();
    await expect(waitLine(page)).toBeFocused();
    expect(server.posts.map(({ text, kind }) => [text, kind])).toEqual([
      [IDEA, "ask"],
      [OWN_IDEA, "ask"],
      [OWN_IDEA, "draft"],
    ]);
    expect(new Set(server.posts.map((post) => post.request_id)).size).toBe(3);
    await finishDraft(page, server, token, projectId);
    await expect(doneLine(page)).toBeFocused();
    await expect(title(page)).toHaveValue(DRAFTED.review_title);
  });

  test("the document opened while the idea is read keeps what is typed, and offers the questions in a line", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await emptyProtocol(page, "ask meanwhile");
    await send(page, IDEA);
    await expect(readingLine(page)).toBeVisible();
    await byHand(page).click();
    await title(page).fill("My own title");

    server.ask(CANDIDATES);
    await expect(waitingLine(page)).toBeVisible();
    // The answer takes nothing: not the focus, not the text.
    await expect(title(page)).toBeFocused();
    await expect(title(page)).toHaveValue("My own title");
    await see(page).click();
    await expect(hide(page)).toHaveAttribute("aria-expanded", "true");
    await expectCandidates(page, CANDIDATES);
    // With unsaved edits, the box would hide them.
    await expect(page.getByRole("button", { name: protocolAsk.change })).toHaveCount(0);
    await expect(page.getByRole("button", { name: protocolAsk.ownWords })).toBeVisible();
    await expect(title(page)).toHaveValue("My own title");

    await draftFrom(page, 0).click();
    await expect(runningLine(page)).toBeFocused();
    await expect(waitingLine(page)).toHaveCount(0);
    await expect(title(page)).toHaveValue("My own title");
    expect(server.posts.map((post) => post.choice?.index)).toEqual([undefined, 0]);
  });

  test("a choice that fails brings the questions back with the reason, and a reload keeps both", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    await emptyProtocol(page, "ask failed");
    await send(page, IDEA);
    await expect(readingLine(page)).toBeVisible();
    server.ask(CANDIDATES);
    await expect(questions(page)).toBeVisible();
    const asked = server.state.draft!.ask;
    await draftFrom(page, 2).click();
    await expect(waitLine(page)).toBeFocused();

    server.failChoice(asked);
    await expect(failure(page)).toBeFocused();
    await expectCandidates(page, CANDIDATES);
    await page.reload();
    await expect(failure(page)).toBeVisible();
    await expectCandidates(page, CANDIDATES);
    await expect(page.getByText(IDEA, { exact: true })).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await expect(draftFrom(page, 2)).toBeEnabled();
    expect(server.posts).toHaveLength(2);
  });

  test("against the previous API the start sends two keys, and the draft lands", async ({ page }) => {
    const server = await draftRoute(page);
    const { token, projectId } = await emptyProtocol(page, "ask previous");
    await send(page, IDEA);
    await expect(waitLine(page)).toBeFocused();
    await expect(readingLine(page)).toHaveCount(0);
    expect(server.posts.map((post) => Object.keys(post).sort())).toEqual([["request_id", "text"]]);
    await finishDraft(page, server, token, projectId);
    await expect(doneLine(page)).toBeFocused();
    await expect(title(page)).toHaveValue(DRAFTED.review_title);
  });

  for (const { name, width, height } of [
    { name: "360px", width: 360, height: 740 },
    { name: "wide", width: 1440, height: 900 },
  ]) {
    test(`${name}, touch, light and dark: the questions, the open line and a failed choice`, async ({ browser }) => {
      test.slow();
      const page = await touchPage(browser, width, height);
      const server = await draftRoute(page, { asks: true });
      server.seed(IDEA, CANDIDATES);
      await loginViaUi(page);
      const projectId = await createProject(page, uniqueName(`ask fits ${name}`));
      // The start box scrolls inside the project view, so it has a scroller more than the document.
      const look = async (state: string, scrollers = 1) => {
        for (const scheme of ["light", "dark"] as const) {
          await setTheme(page, scheme);
          await expectFitsPhone(page, `${name} ${state}, ${scheme}`, PAGE, scrollers);
          expect(await pastTheEdges(page), `${name} ${state}, ${scheme}: past the window`).toEqual([]);
          expect(await violations(page, PAGE), `${name} ${state}, ${scheme}`).toEqual([]);
        }
        await setTheme(page, "light");
      };
      await page.goto(`/projects/${projectId}?tab=protocol`);
      await expectCandidates(page, CANDIDATES);
      await look("questions", 2);
      await openReviews(page, CANDIDATES.length);
      await look("questions, reviews opened", 2);

      server.failChoice(server.state.draft!.ask);
      await page.reload();
      await expect(failure(page)).toBeVisible();
      await expectCandidates(page, CANDIDATES);
      await look("failed choice", 2);

      await byHand(page).click();
      await expect(see(page)).toBeVisible();
      await look("line, closed");
      await see(page).click();
      await expectCandidates(page, CANDIDATES);
      await openReviews(page, CANDIDATES.length);
      await look("line, open, reviews opened");
    });
  }

  test("360px, touch: a question's button is on the first screen, and its reviews are closed until asked for", async ({ browser }) => {
    const page = await touchPage(browser, 360, 740);
    const server = await draftRoute(page, { asks: true });
    server.seed(IDEA, CANDIDATES);
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("ask reviews"));
    await page.goto(`/projects/${projectId}?tab=protocol`);
    await expect(questions(page)).toBeVisible({ timeout: 30_000 });
    await expectCandidates(page, CANDIDATES);
    const fold = reviews(page, 0);
    const links = cards(page).nth(0).getByRole("link");
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(links).toHaveCount(0);

    await settled(page);
    // The top bar lies over the view's scroller: the title comes to just under it, and the button
    // must be within what is left of the screen.
    const bar = (await page.locator("header").first().boundingBox())!;
    const barEnd = bar.y + bar.height;
    await questions(page).evaluate((element, margin) => {
      (element as HTMLElement).style.scrollMarginTop = `${margin}px`;
      element.scrollIntoView({ block: "start" });
    }, barEnd);
    expect((await questions(page).boundingBox())!.y).toBeGreaterThanOrEqual(barEnd - 1);
    await expect(draftFrom(page, 0)).toBeInViewport({ ratio: 1 });
    // Both are 44px on touch, and the two hit boxes do not overlap.
    await expectFitsPhone(page, "reviews closed", PAGE, 2);
    const middle = async (locator: Locator) => {
      const area = (await locator.boundingBox())!;
      return area.y + area.height / 2;
    };
    expect((await middle(fold)) - (await middle(draftFrom(page, 0)))).toBeGreaterThanOrEqual(44);

    await tabTo(page, fold);
    await page.keyboard.press("Enter");
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(links.first()).toBeVisible();
    await expect(cards(page).nth(1).getByRole("link")).toHaveCount(0);
    await expectFitsPhone(page, "reviews opened", PAGE, 2);
    await page.keyboard.press("Enter");
    await expect(links).toHaveCount(0);
  });

  test("a long idea shows three lines, and the rest on demand, also after a resize", async ({ page }) => {
    const server = await draftRoute(page, { asks: true });
    server.seed(MIDDLING_IDEA, CANDIDATES);
    await emptyProtocol(page, "ask fold");
    const idea = page.getByText(MIDDLING_IDEA, { exact: true });
    const more = page.getByRole("button", { name: "Show more" });
    const less = page.getByRole("button", { name: "Show less" });
    /** How many lines are painted, and whether any is left out. */
    const painted = () =>
      idea.evaluate((element) => ({
        lines: Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)),
        cut: element.scrollHeight > element.clientHeight,
      }));
    await expect(idea).toBeVisible();
    expect((await painted()).cut).toBe(false);
    await expect(more).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 740 });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    expect(await painted()).toEqual({ lines: 3, cut: true });
    await more.click();
    await expect(less).toHaveAttribute("aria-expanded", "true");
    const open = await painted();
    expect(open.cut).toBe(false);
    expect(open.lines).toBeGreaterThan(3);
    await less.click();
    expect(await painted()).toEqual({ lines: 3, cut: true });

    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(more).toHaveCount(0);
    expect((await painted()).cut).toBe(false);
  });

  for (const { width, height } of [
    { width: 360, height: 740 },
    { width: 740, height: 360 },
  ]) {
    test(`${width}x${height}: the opened questions scroll in their own panel, and the document stays in reach`, async ({ browser }) => {
      const page = await touchPage(browser, width, height);
      await documentWithQuestions(page, IDEA, CANDIDATES, `ask panel ${width}`);
      await see(page).click();
      await expectCandidates(page, CANDIDATES);
      const panel = await panelOf(page);
      await settled(page);
      const size = await panel.evaluate((element) => ({ shown: element.clientHeight, all: element.scrollHeight }));
      expect(size.shown).toBeLessThanOrEqual(height * 0.6 + 1);
      expect(size.all).toBeGreaterThan(size.shown);

      // By keyboard: each stop is brought into the panel.
      await hide(page).focus();
      for (const target of [draftFrom(page, 0), draftFrom(page, 2), page.getByRole("button", { name: protocolAsk.ownWords })]) {
        await tabTo(page, target);
        await expect.poll(() => insidePanel(panel, target), { message: "the focused control is in the panel's view" }).toBe(true);
      }
      expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

      // The document below keeps room on screen: the section strip and more than a 44px row under it.
      const document_ = panel.locator("xpath=following-sibling::*[last()]").locator("main");
      const height_ = () => document_.evaluate((element) => Math.min(element.getBoundingClientRect().bottom, window.innerHeight) - element.getBoundingClientRect().top);
      expect(await height_(), "height left to the document").toBeGreaterThanOrEqual(72);

      // Two scrollers, one inside the page: each moves under the pointer, and the other stays.
      const scrolled = (locator: Locator) => locator.evaluate((element) => element.scrollTop);
      const wheelOver = async (locator: Locator, by: number) => {
        const area = (await locator.boundingBox())!;
        await page.mouse.move(area.x + area.width / 2, area.y + Math.min(area.height, height - area.y) / 2);
        await page.mouse.wheel(0, by);
      };
      await panel.evaluate((element) => (element.scrollTop = 0));
      const documentAt = await scrolled(document_);
      await wheelOver(panel, 150);
      await expect.poll(() => scrolled(panel)).toBeGreaterThan(0);
      expect(await scrolled(document_)).toBe(documentAt);
      const panelAt = await scrolled(panel);
      await wheelOver(document_, 200);
      await expect.poll(() => scrolled(document_)).toBeGreaterThan(documentAt);
      expect(await scrolled(panel)).toBe(panelAt);
    });
  }

  test("360px: long words and three 400-character questions stay inside the page", async ({ browser }) => {
    const page = await touchPage(browser, 360, 740);
    const server = await draftRoute(page, { asks: true });
    server.seed(LONG_IDEA, LONG_CANDIDATES);
    await loginViaUi(page);
    const projectId = await createProject(page, uniqueName("ask long"));
    await page.goto(`/projects/${projectId}?tab=protocol`);
    await expectCandidates(page, LONG_CANDIDATES);
    expect(LONG_CANDIDATES.map((candidate) => candidate.question.length)).toEqual([400, 400, 400]);
    await expect(page.getByRole("button", { name: "Show more" })).toBeVisible();
    await openReviews(page, LONG_CANDIDATES.length);
    await expectFitsPhone(page, "long, box", PAGE, 2);
    expect(await pastTheEdges(page), "start box").toEqual([]);
    await page.getByRole("button", { name: "Show more" }).click();
    expect(await pastTheEdges(page), "idea open").toEqual([]);

    await byHand(page).click();
    await see(page).click();
    await expectCandidates(page, LONG_CANDIDATES);
    await openReviews(page, LONG_CANDIDATES.length);
    await expectFitsPhone(page, "long, panel", PAGE);
    expect(await pastTheEdges(page), "panel").toEqual([]);
    const panel = await panelOf(page);
    expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });
});
