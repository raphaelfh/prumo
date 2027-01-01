import { expect, test, type Browser, type Page } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { loginViaUiAs } from "../_fixtures/auth";
import { login } from "../_fixtures/ensure-fixtures";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import {
  FIXTURE_PASSWORD,
  OWNER_EMAIL,
  PROBAST_GLOBAL_TEMPLATE_ID,
  SCREENING_PROJECT_ID,
  VIEWER_EMAIL,
} from "../_fixtures/fixture-ids";
import { made, removeMade } from "../_fixtures/new-project";
import { expectFitsPhone, touchPage } from "../_fixtures/phone";
import { apiGet, pastKeyGuard } from "../_fixtures/screening-page";
import {
  ANSWER_ROUTE,
  answers,
  answerSaved,
  answerWith,
  countAnswers,
  headline,
  onePersonDecides,
  openTitleList,
  openSetup,
  panelView,
  projectToScreen,
  queueOf,
  readyToAnswer,
  recordTitle,
  setupButton,
  startButton,
  storedAnswers,
  watchPresses,
  windowOf,
} from "../_fixtures/screening-title";
import { settled } from "../_fixtures/settled";
import { adminSelect } from "../_fixtures/supabase-admin";

const panelToggle = (page: Page) => page.getByTestId("pinned-toggle-right").getByRole("button");
/** One second with nothing sent: an answer leaves in the same tick as its key. */
const quiet = (page: Page) => page.waitForTimeout(1_000);

const ownerPage = (browser: Browser) => windowOf(browser, OWNER_EMAIL);

/** A project of its own that one person screens, open on the first record of its queue. */
async function reading(page: Page, label: string, records: number) {
  const projectId = await projectToScreen(page, label, records);
  const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  await onePersonDecides(token, projectId);
  const queue = await queueOf(token, projectId);
  await openTitleList(page, projectId);
  await startButton(page).click();
  await expect(recordTitle(page, queue[0])).toBeFocused({ timeout: 30_000 });
  return { projectId, token, queue };
}

/**
 * Title & abstract on projects of their own, run by `screening.ui.e2e.ts`: the first answer, the
 * pace, what is lost and sent again, the keys that must store nothing, the reader who may not
 * answer, a project with extraction data, the phone and the layout. Every test removes its project.
 */
export function titleTests() {
  test.describe("Title & abstract", () => {
    test.beforeEach(() => test.setTimeout(120_000));
    test.afterEach(removeMade);

    test("from records and no set-up, one click then I stores a decision", async ({ browser }) => {
      const page = await ownerPage(browser);
      const projectId = await projectToScreen(page, "first answer", 3);
      await openTitleList(page, projectId);
      await expect(headline(page)).toHaveText("3 left");
      await expect(page.getByText("Nobody has chosen who decides. The first answer sets one person.")).toBeVisible();
      await startButton(page).click();
      await expect(page.locator("article").getByRole("heading").first()).toBeFocused();
      await answerWith(page, "i");
      await expect(page.getByText("You: Include.")).toBeVisible();
      expect((await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(["include"]);
      const config = await apiGet<{ reviewer_count: number | null }>(
        `/projects/${projectId}/screening/config`,
        await login(OWNER_EMAIL, FIXTURE_PASSWORD),
      );
      expect(config.reviewer_count).toBe(1); // the first answer set one person
    });

    test("one answer every 400 ms stores twelve of twelve, and no press is lost", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId } = await reading(page, "pace", 12);
      const sent = countAnswers(page);
      const presses = await watchPresses(page);
      // As a person does: the same pace to the last record, whatever the app says meanwhile.
      for (let pressed = 0; pressed < 60 && !(await headline(page).isVisible()); pressed++) {
        await page.waitForTimeout(400);
        await page.keyboard.press("i");
      }
      await expect(headline(page)).toHaveText("None left");
      const seen = await presses();
      const lost = seen.filter(({ title, due }, at) => due && seen[at + 1]?.title === title);
      expect(lost, "presses on a record that could be answered, which stayed open").toEqual([]);
      expect(sent()).toBe(12);
      expect((await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(Array(12).fill("include"));
    });

    test("a failed save stops the queue: the next answer is not sent, and Retry stores both", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId, queue } = await reading(page, "failed save", 4);
      const sent = countAnswers(page);
      // The first answer is held back until the second was given, then it is lost on its way.
      let lose = () => {};
      const lost = new Promise<void>((resolve) => (lose = resolve));
      await page.route(ANSWER_ROUTE, async (route) => {
        await lost;
        await route.abort();
      }, { times: 1 });
      await pastKeyGuard(page);
      await page.keyboard.press("i");
      await expect(recordTitle(page, queue[1])).toBeFocused();
      await pastKeyGuard(page);
      await page.keyboard.press("e");
      await expect(recordTitle(page, queue[2])).toBeFocused();
      lose();
      await expect(page.getByText("Not saved.", { exact: true })).toBeVisible();
      await expect(recordTitle(page, queue[0])).toBeVisible();
      await quiet(page);
      expect(sent()).toBe(1);
      expect(await storedAnswers(projectId)).toEqual([]);

      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.getByText("Not saved.", { exact: true })).toBeHidden();
      await expect.poll(async () => (await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(["include", "exclude"]);
      expect(sent()).toBe(3);
    });

    test("the server stored it but the response was lost: Retry leaves one answer, and one U takes it back", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId, queue } = await reading(page, "lost response", 3);
      await page.route(ANSWER_ROUTE, async (route) => {
        await route.fetch();
        await route.abort();
      }, { times: 1 });
      await pastKeyGuard(page);
      await page.keyboard.press("i");
      await expect(page.getByText("Not saved.", { exact: true })).toBeVisible();
      expect(await storedAnswers(projectId)).toHaveLength(1);

      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(recordTitle(page, queue[1])).toBeVisible();
      await expect(page.getByText("You: Include.")).toBeVisible();
      expect(await storedAnswers(projectId)).toHaveLength(1);

      await page.keyboard.press("u");
      await expect(recordTitle(page, queue[0])).toBeVisible();
      const [answer, undo, ...others] = await storedAnswers(projectId);
      expect(answer).toMatchObject({ decision: "include", withdraws_id: null });
      expect(undo.withdraws_id).not.toBeNull();
      expect(others).toEqual([]);
      await openTitleList(page, projectId);
      await expect(headline(page)).toHaveText("3 left");
    });

    test("a held key, a double press and a burst answer one record", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId, queue } = await reading(page, "keys", 4);
      const sent = countAnswers(page);
      const presses = [
        async () => {
          // A key held down repeats.
          for (let repeat = 0; repeat < 20; repeat++) {
            await page.keyboard.down("i");
            await page.waitForTimeout(50);
          }
          await page.keyboard.up("i");
        },
        async () => {
          await page.keyboard.press("i");
          await page.keyboard.press("i");
        },
        async () => {
          for (const key of ["i", "e", "m"]) await page.keyboard.press(key);
        },
      ];
      for (const [at, press] of presses.entries()) {
        await expect(recordTitle(page, queue[at])).toBeFocused();
        await pastKeyGuard(page);
        const saved = answerSaved(page);
        await press();
        expect((await saved).status()).toBe(200);
        await expect(recordTitle(page, queue[at + 1])).toBeFocused();
        await quiet(page);
        expect(sent(), `press ${at + 1}`).toBe(at + 1);
      }
      expect((await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(["include", "include", "include"]);
    });

    test("U then I at once stores nothing on the next record", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId, queue } = await reading(page, "undo then I", 3);
      await answerWith(page, "e");
      await expect(recordTitle(page, queue[1])).toBeFocused();
      await pastKeyGuard(page);
      const sent = countAnswers(page);
      await page.keyboard.press("u");
      await page.keyboard.press("i");
      await expect(recordTitle(page, queue[0])).toBeVisible();
      await quiet(page);
      expect(sent()).toBe(0);
      expect(await storedAnswers(projectId)).toHaveLength(2); // the answer and what took it back
      await expect(recordTitle(page, queue[0])).toBeVisible();
    });

    test("G E and G R store nothing", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId } = await reading(page, "go to", 2);
      const sent = countAnswers(page);
      // Back at once: a section that writes its own address as it opens would undo it.
      for (const [key, address] of [["e", /[?&]tab=extraction\b/], ["r", /[?&]tab=prisma\b/]] as const) {
        await pastKeyGuard(page);
        await page.keyboard.press("g");
        await page.keyboard.press(key);
        await expect(page).toHaveURL(address);
        await page.goBack();
        await expect(answers(page)).toBeVisible();
      }
      await quiet(page);
      expect(sent()).toBe(0);
      expect(await storedAnswers(projectId)).toEqual([]);
    });

    test("Setup open: I, E and M store nothing, and Esc brings Criteria back", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId } = await reading(page, "setup open", 2);
      await expect(panelView(page, "Criteria")).toBeVisible();
      const sent = countAnswers(page);
      const setup = await openSetup(page);
      await expect(page.getByText("Answer keys wait while Setup is open. Esc closes it.")).toBeVisible();
      await pastKeyGuard(page);
      for (const key of ["i", "e", "m"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(300);
      }
      expect(sent()).toBe(0);
      // What was picked and not saved outlives the visit.
      await setup.getByRole("radio", { name: "No full-text step", exact: true }).check();
      await page.keyboard.press("Escape");
      await expect(panelView(page, "Criteria")).toBeVisible();
      await expect(setup).toBeHidden();
      await openSetup(page);
      await expect(setup.getByRole("radio", { name: "No full-text step", exact: true })).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(panelView(page, "Criteria")).toBeVisible();
      expect(await storedAnswers(projectId)).toEqual([]);
      await answerWith(page, "i");
      expect(await storedAnswers(projectId)).toHaveLength(1);
    });

    test("single keys off, then on again by click", async ({ browser }) => {
      const page = await ownerPage(browser);
      const { projectId } = await reading(page, "single keys", 2);
      const sent = countAnswers(page);
      await page.keyboard.press("Shift+?");
      const keys = panelView(page, "Keys");
      const single = keys.getByRole("switch", { name: "Single-key shortcuts" });
      await single.click();
      await expect(single).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(panelView(page, "Criteria")).toBeVisible();
      await pastKeyGuard(page);
      for (const key of ["i", "Shift+?"]) await page.keyboard.press(key);
      await quiet(page);
      expect(sent()).toBe(0);
      await expect(keys).toBeHidden();

      // `?` is a single key too: the way back is the panel's own menu.
      await panelView(page, "Criteria").getByRole("button", { name: "Criteria", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Keys", exact: true }).click();
      await single.click();
      await expect(single).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(panelView(page, "Criteria")).toBeVisible();
      await answerWith(page, "i");
      expect(await storedAnswers(projectId)).toHaveLength(1);
    });

    test("a viewer reads Setup and has no button", async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      made.windows.add(context);
      const page = await context.newPage();
      await loginViaUiAs(page, VIEWER_EMAIL, FIXTURE_PASSWORD);
      await openTitleList(page, SCREENING_PROJECT_ID);
      await expect(headline(page)).toHaveText("5 articles. 0 decided.");
      await expect(startButton(page)).toHaveCount(0);
      const setup = await openSetup(page);
      await expect(setup).toContainText("Nobody has chosen yet.");
      await expect(setup.getByRole("radio")).toHaveCount(0);
      await expect(setup.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      // The queue's address offers no answer either.
      await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=screening&screeningTab=title_abstract&read=1`);
      await expect(headline(page)).toHaveText("5 articles. 0 decided.");
      await expect(answers(page)).toHaveCount(0);
    });

    test("a project with extraction data: the answer is refused until a manager confirms in Setup", async ({ browser }) => {
      const page = await ownerPage(browser);
      const projectId = await projectToScreen(page, "extraction data", 1);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const [article] = (
        await apiGet<{ rows: Array<{ article_id: string }> }>(
          `/projects/${projectId}/screening/records?phase=title_abstract`,
          token,
        )
      ).rows;
      const post = async <T>(path: string, body: object): Promise<T> => {
        const reply = await fetch(`${loadE2EEnv().apiUrl}/api/v1${path}`, {
          method: "POST",
          headers: authHeaders(token, createTraceId("e2e-screening-run")),
          body: JSON.stringify(body),
        });
        expect(reply.ok, await reply.clone().text()).toBe(true);
        return ((await reply.json()) as { data: T }).data;
      };
      const opened = await post<{ run_id: string; instances_by_entity_type: Record<string, string> }>("/hitl/sessions", {
        kind: "quality_assessment",
        project_id: projectId,
        article_id: article.article_id,
        global_template_id: PROBAST_GLOBAL_TEMPLATE_ID,
      });
      // An answer is what counts as data: a form that was only opened does not.
      const sections = Object.keys(opened.instances_by_entity_type).join(",");
      const [field] = await adminSelect<{ id: string; entity_type_id: string }>(
        "extraction_fields",
        `select=id,entity_type_id&name=eq.risk_of_bias&entity_type_id=in.(${sections})`,
      );
      await post(`/runs/${opened.run_id}/decisions`, {
        instance_id: opened.instances_by_entity_type[field.entity_type_id],
        field_id: field.id,
        decision: "edit",
        value: { value: "Low" },
      });

      await openTitleList(page, projectId);
      await startButton(page).click();
      await readyToAnswer(page);
      const refused = answerSaved(page);
      await page.keyboard.press("i");
      expect((await refused).status()).toBe(409);
      await expect(page.getByText("Not saved.", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Open Setup", exact: true }).click();
      const save = panelView(page, "Setup").getByRole("button", { name: "Save", exact: true });
      await expect(save).toHaveAttribute("aria-disabled", "false");
      await save.click();
      const ask = page.getByRole("dialog");
      // Marked as selected elsewhere, the record would leave the queue: here it is to be screened.
      await ask.getByRole("checkbox").uncheck();
      await ask.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Saved who decides")).toBeVisible();
      expect(await storedAnswers(projectId)).toEqual([]);

      const saved = answerSaved(page);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      expect((await saved).status()).toBe(200);
      expect((await storedAnswers(projectId)).map(({ decision }) => decision)).toEqual(["include"]);
    });

    test("on a phone: read, open Criteria from the bar, answer, undo, and undo the last answer from the list", async ({ browser }) => {
      const page = await touchPage(browser, 390, 844);
      await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
      const projectId = await projectToScreen(page, "phone", 2);
      const token = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const [first, second] = await queueOf(token, projectId);
      // The record scrolls inside the project view.
      const fits = (where: string, views = 1) => expectFitsPhone(page, where, ["main", "header"], views);
      await openTitleList(page, projectId);
      await fits("list");
      await startButton(page).tap();
      await expect(recordTitle(page, first)).toBeVisible({ timeout: 30_000 });
      await fits("record", 2);

      await page.getByRole("button", { name: "Criteria", exact: true }).tap();
      const criteria = page.getByRole("region", { name: "Criteria" });
      await expect(criteria).toBeVisible();
      for (const name of ["Exclude", "Maybe", "Include"]) {
        await expect(answers(page).getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
      }
      await fits("record with Criteria", 2);
      await criteria.getByRole("button", { name: "Close" }).tap();
      await expect(criteria).toBeHidden();

      const include = async () => {
        await readyToAnswer(page);
        const saved = answerSaved(page);
        await answers(page).getByRole("button", { name: "Include", exact: true }).tap();
        expect((await saved).status()).toBe(200);
      };
      const undo = page.getByRole("button", { name: "Undo", exact: true });
      await include();
      await expect(recordTitle(page, second)).toBeVisible();
      await undo.tap();
      await expect(recordTitle(page, first)).toBeVisible();
      await include();
      await expect(recordTitle(page, second)).toBeVisible();
      await include();
      await expect(headline(page)).toHaveText("None left");
      await fits("list with nothing left");
      await undo.tap();
      await expect(recordTitle(page, second)).toBeVisible();
      await openTitleList(page, projectId);
      await expect(headline(page)).toHaveText("1 left");
    });

    for (const [width, height, touch] of [
      [1440, 900, false],
      [1280, 720, false],
      [820, 1180, true],
      [390, 844, true],
    ] as const) {
      test(`the record keeps its layout at ${width}x${height}`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
        made.windows.add(context);
        const page = await context.newPage();
        await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
        // More criteria than a phone shows at once; the protocol itself is not what is tested here.
        await page.route(/\/screening\/records\?/, async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          body.data.inclusion_criteria = Array.from({ length: 40 }, (_, n) => `Criterion ${n + 1}: adults followed for a year or longer`);
          await route.fulfill({ response, json: body });
        });
        made.routed.add(page);
        const { queue } = await reading(page, "layout", 3);
        const layout = async (where: string) => {
          await settled(page);
          const found = await page.evaluate(() => {
            const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
            const abstract = [...document.querySelectorAll("article p")].find((p) => p.textContent!.includes("We followed"))!;
            return {
              sideways: document.documentElement.scrollWidth - window.innerWidth,
              headers: [...document.querySelectorAll("header")].map((header) => header.getBoundingClientRect().height),
              content: box("main").width,
              text: box("article").left,
              // The buttons stand at its foot, so only its own height tells when its line grows.
              bar: document.querySelector('[role=group][aria-label="Your answer"]')!.parentElement!.getBoundingClientRect().height,
              answers: [...document.querySelectorAll('[role=group][aria-label="Your answer"] button')].map((button) => {
                const { left, right, top, bottom } = button.getBoundingClientRect();
                return { left, right, top, bottom };
              }),
              textSize: getComputedStyle(abstract).fontSize,
              textWidth: box("article").width,
            };
          });
          expect(found.sideways, where).toBeLessThanOrEqual(0);
          expect(found.headers, where).toEqual([48]);
          expect(found.textSize, where).toBe("16px");
          expect(found.textWidth, `${where}: 36em of text`).toBeLessThanOrEqual(36 * 16);
          expect(found.answers, where).toHaveLength(3);
          for (const { left, right, top, bottom } of found.answers) {
            expect(left, where).toBeGreaterThanOrEqual(0);
            expect(right, where).toBeLessThanOrEqual(width);
            expect(top, where).toBeGreaterThanOrEqual(48);
            expect(bottom, where).toBeLessThanOrEqual(height);
            expect(bottom - top, where).toBeGreaterThanOrEqual(touch ? 44 : 24);
          }
          return found;
        };
        /** The bar has one height, whatever its line says: no answer moves under the finger. */
        const barStays = async (empty: Awaited<ReturnType<typeof layout>>) => {
          await answerWith(page, "e");
          await expect(recordTitle(page, queue[1])).toBeVisible();
          await expect(page.getByText("You: Exclude.")).toBeVisible();
          const { bar, answers: boxes } = await layout("the line with the last record");
          expect({ bar, boxes }).toEqual({ bar: empty.bar, boxes: empty.answers });
        };
        if (width < 800) {
          const closed = await layout("Criteria closed");
          await page.getByRole("button", { name: "Criteria", exact: true }).tap();
          const criteria = page.getByRole("region", { name: "Criteria" });
          await expect(criteria).toBeVisible();
          expect((await layout("Criteria open")).answers).toEqual(closed.answers);
          const sheet = await criteria.evaluate((element) => {
            const list = element.lastElementChild!;
            return {
              share: element.getBoundingClientRect().height / element.parentElement!.getBoundingClientRect().height,
              scrolls: list.scrollHeight > list.clientHeight,
            };
          });
          expect(sheet.scrolls, "the criteria do not fit").toBe(true);
          expect(sheet.share).toBeLessThanOrEqual(0.601);
          await criteria.getByRole("button", { name: "Close" }).tap();
          await expect(criteria).toBeHidden();
          await barStays(closed);
          return;
        }

        // A first visit from 800 up has Criteria open; the shortcut acts once a press.
        const criteria = panelView(page, "Criteria");
        await expect(criteria).toBeVisible();
        const open = await layout("panel open");
        expect(open.content).toBeGreaterThanOrEqual(480);
        await barStays(open);
        await openSetup(page);
        // A touch screen has no keys to speak of.
        await expect(page.getByText("Answer keys wait while Setup is open. Esc closes it.")).toBeVisible({ visible: !touch });
        const waiting = await layout("the line with a message");
        expect({ bar: waiting.bar, boxes: waiting.answers }).toEqual({ bar: open.bar, boxes: open.answers });
        await page.keyboard.press("Escape");
        await expect(criteria).toBeVisible();
        const toggle = await panelToggle(page).boundingBox();
        await page.keyboard.press("Control+Shift+B");
        await expect(criteria).toBeHidden();
        const closed = await layout("panel closed");
        expect(await panelToggle(page).boundingBox()).toEqual(toggle);
        expect(closed.text).toBe(open.text);
        // At 820 the panel leaves the bar under 35rem, where the three answers share its width.
        const fixed = width >= 1280 ? 3 : 1;
        const lefts = ({ answers: boxes }: typeof open) => boxes.slice(0, fixed).map(({ left }) => left);
        expect(lefts(closed)).toEqual(lefts(open));
        await page.reload();
        // The bar stands before the text, which is what is measured below.
        await expect(recordTitle(page, queue[1])).toBeVisible({ timeout: 30_000 });
        await expect(criteria).toBeHidden(); // remembered
        await page.keyboard.press("Control+Shift+B");
        await expect(criteria).toBeVisible();

        // As wide as it goes, the content keeps its 480; the arrow follows the handle's own side.
        const resizer = page.getByRole("separator", { name: "Resize side panel" });
        await resizer.focus();
        await settled(page);
        const before = (await criteria.boundingBox())!.width;
        await page.keyboard.press("ArrowRight");
        await expect.poll(async () => (await criteria.boundingBox())!.width).toBeLessThan(before);
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowLeft");
        expect((await layout("panel at its widest")).content).toBeGreaterThanOrEqual(480);
        await expect(setupButton(page)).toBeVisible();
      });
    }
  });
}
