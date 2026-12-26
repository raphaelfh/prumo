import { expect, test, type Browser } from "@playwright/test";

import { authHeaders } from "../_fixtures/api";
import { loginViaUiAs } from "../_fixtures/auth";
import { login } from "../_fixtures/ensure-fixtures";
import { createTraceId, loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, OWNER_EMAIL, SCREENING_ARTICLES, SCREENING_PROJECT_ID } from "../_fixtures/fixture-ids";
import {
  resetScreeningProject,
  seedChain,
  seedCopySelected,
  seedRuleRemoval,
  seedWideGroup,
} from "../_fixtures/screening";
import {
  answerByKey,
  apiGet,
  decideByApi,
  DUPLICATES_URL,
  duplicatesSaved,
  groupHeading,
  pastKeyGuard,
  type RecordsResponse,
  SCREENING_URL,
} from "../_fixtures/screening-page";

const [ALPHA, , GAMMA, ALPHA_DUPLICATE] = SCREENING_ARTICLES;

/** The owner on the Duplicates screen of a window of its own, a phone when it has touch. */
async function openDuplicates(browser: Browser, width: number, height: number, hasTouch = false) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch, isMobile: hasTouch });
  const page = await context.newPage();
  await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
  await page.goto(DUPLICATES_URL);
  return { context, page };
}

/**
 * The Duplicates screen, run by `screening.ui.e2e.ts`: the two share one project, so they share
 * its serial order. CI has no worker to run a check, so each test seeds by service role what
 * one would leave. Each ends on a reset, so the tests below still start from the clean state
 * proved above.
 */
export function duplicatesTests() {
  test.describe("Duplicates", () => {
    test.beforeEach(async () => {
      test.setTimeout(120_000);
      await resetScreeningProject();
    });
    test.afterAll(async () => {
      await resetScreeningProject();
    });

    test("on a phone, restores a record a rule removed, takes that back, and answers by touch", async ({ browser }) => {
      await seedRuleRemoval();
      const { context, page } = await openDuplicates(browser, 390, 844, true);
      await expect(page.getByText("No duplicates to compare.")).toBeVisible();

      await page.getByRole("button", { name: "Toggle side panel" }).tap();
      await page.getByRole("button", { name: "Removed", exact: true }).tap();
      const panel = page.getByRole("complementary", { name: "Removed" });
      const row = panel.getByRole("listitem").filter({ hasText: ALPHA_DUPLICATE.title });
      await expect(row).toContainText("Same PMID");
      await row.getByRole("button", { name: "Restore" }).tap();
      await expect(panel.getByText("Restored", { exact: true })).toBeVisible();
      await expect(panel.getByText("Nothing is removed.")).toBeVisible();
      await panel.getByRole("button", { name: "Undo", exact: true }).tap();
      await expect(panel.getByText("Undone.", { exact: true })).toBeVisible();
      await expect(row).toContainText("Same PMID"); // the rule's again, not a person's
      await context.close();

      await resetScreeningProject();
      await seedChain();
      const phone = await openDuplicates(browser, 390, 844, true);
      await expect(groupHeading(phone.page, 1, 1)).toBeVisible();
      // Its card is partly under the answer bar, and stays there: the first tap ticks it.
      const third = phone.page.getByRole("checkbox", { name: "Same as the kept one, copy 3" });
      await third.tap();
      await expect(third).toBeChecked();
      await pastKeyGuard(phone.page);
      const saved = duplicatesSaved(phone.page);
      await phone.page.getByRole("button", { name: /^Same record: remove 2/ }).tap();
      expect((await saved).status()).toBe(200);
      await expect(phone.page.getByText("2 removed.", { exact: true }).first()).toBeVisible();
      await phone.page.getByRole("button", { name: /^Undo/ }).tap();
      await expect(groupHeading(phone.page, 1, 1)).toBeVisible();
      await phone.context.close();
    });

    test("by keyboard, a group of three: ticks, what is asked next, None is the same and Undo", async ({ browser }) => {
      await seedChain();
      const { context, page } = await openDuplicates(browser, 1440, 900);
      await expect(groupHeading(page, 1, 1)).toBeVisible();
      const direct = page.getByRole("checkbox", { name: "Same as the kept one, copy 2" });
      const through = page.getByRole("checkbox", { name: "Same as the kept one, copy 3" });
      await expect(direct).toBeChecked();
      await expect(through).not.toBeChecked();
      await expect(page.getByText("Looks like copy 2, not like the kept one")).toBeVisible();
      await page.keyboard.press("3");
      await expect(through).toBeChecked();
      await page.keyboard.press("3");
      await expect(through).not.toBeChecked();

      // A copy unticked by hand is answered too, so start again with none touched. Only the
      // ticked copy goes; the one that was joined through it is asked against the kept one.
      await page.reload();
      await expect(direct).toBeChecked();
      await answerByKey(page, "s");
      await expect(page.getByRole("group", { name: "Copy 2, Manual" })).toContainText(GAMMA.title);
      await answerByKey(page, "d");
      await expect(page.getByText("No duplicates to compare.")).toBeVisible();
      await page.keyboard.press("u");
      await expect(page.getByRole("group", { name: "Copy 2, Manual" })).toContainText(GAMMA.title);
      await context.close();
    });

    test("holds a copy out of the queue, and asks before a selected one is removed", async ({ browser }) => {
      const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
      const send = async (method: string, path: string, body: unknown) => {
        const res = await fetch(`${loadE2EEnv().apiUrl}/api/v1/projects/${SCREENING_PROJECT_ID}/screening/${path}`, {
          method,
          headers: authHeaders(ownerToken, createTraceId("e2e-duplicates")),
          body: JSON.stringify(body),
        });
        expect(res.status, await res.clone().text()).toBe(200);
      };
      await send("PUT", "policy", {
        title_abstract: "one_person",
        full_text: "one_person",
        expected_title_abstract_id: null,
        expected_full_text_id: null,
      });

      const { context, page } = await openDuplicates(browser, 1440, 900);
      await page.goto(`${SCREENING_URL}&screeningTab=title_abstract&status=all`);
      await expect(page.getByRole("row").filter({ hasText: ALPHA_DUPLICATE.title })).toContainText("Possible duplicate");
      // All five articles are in screening; only the copy waits outside the queue.
      await expect(page.getByRole("tab", { name: "All 5", exact: true })).toBeVisible();
      await page.getByRole("tab", { name: "To screen 4", exact: true }).click();
      await expect(page.getByRole("button", { name: ALPHA_DUPLICATE.title, exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: ALPHA.title, exact: true })).toBeVisible();

      // Alpha has an answer, so it stays the kept one; its copy is selected outside prumo.
      const records = await apiGet<RecordsResponse>(
        `/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`,
        ownerToken,
      );
      await decideByApi(ownerToken, records.rows.find((r) => r.article_id === ALPHA.id)!.assignment_id, "include");
      await seedCopySelected();
      await page.goto(DUPLICATES_URL);
      await expect(groupHeading(page, 1, 1)).toBeVisible();
      const ask = page.getByRole("dialog", { name: "These records hold data" });
      await pastKeyGuard(page);
      await page.keyboard.press("s");
      await expect(ask).toContainText(ALPHA_DUPLICATE.title);
      await expect(ask).toContainText("Selected outside this review");
      await page.keyboard.press("Escape");
      await expect(ask).toBeHidden();
      await expect(groupHeading(page, 1, 1)).toBeVisible();
      await page.waitForTimeout(700); // the same key is not taken twice within 600 ms
      await page.keyboard.press("s");
      await expect(ask).toBeVisible();
      const saved = duplicatesSaved(page);
      await ask.getByRole("button", { name: "Same record" }).click();
      expect((await saved).status()).toBe(200);
      await expect(page.getByText("No duplicates to compare.")).toBeVisible();
      await context.close();
    });

    for (const [width, height, touch] of [
      [1440, 900, false],
      [1280, 720, false],
      [820, 1180, true],
      [390, 844, true],
    ] as const) {
      test(`keeps its layout at ${width}x${height}`, async ({ browser }) => {
        await seedWideGroup();
        const { context, page } = await openDuplicates(browser, width, height, touch);
        await expect(groupHeading(page, 1, 1)).toBeVisible();
        const buttons = [
          page.getByRole("button", { name: /^None is the same/ }),
          page.getByRole("button", { name: /^Same record: remove 4/ }),
        ];
        const boxes = async () => Promise.all(buttons.map(async (button) => (await button.boundingBox())!));
        const fits = async () => {
          const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(sideways).toBeLessThanOrEqual(0);
          for (const box of await boxes()) {
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width);
            expect(box.y + box.height).toBeLessThanOrEqual(height);
          }
          if (!touch) return;
          // The target is the painted box or its transparent `::after`, whichever is larger;
          // a tick is also pressed by its label.
          const small = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("main button:not([role=checkbox]), main label")]
              .map((control) => {
                const box = control.getBoundingClientRect();
                const after = getComputedStyle(control, "::after");
                const width = Math.max(box.width, parseFloat(after.width) || 0);
                const height = Math.max(box.height, parseFloat(after.height) || 0);
                return { name: control.ariaLabel ?? control.textContent, width, height };
              })
              .filter(({ width, height }) => width < 44 || height < 44),
          );
          expect(small).toEqual([]);
        };
        await fits();

        // The tick with the focus is clear of the fixed column.
        const last = page.getByRole("checkbox", { name: "Same as the kept one, copy 5" });
        await last.focus();
        await expect(last).toBeInViewport({ ratio: 1 });
        const region = page.getByRole("region", { name: "Copies to compare" });
        // Scrolled to its last copies, the kept one still stands at the left edge, whole.
        const keptIsFixed = async () => {
          await region.evaluate((scroller) => scroller.scrollTo({ left: scroller.scrollWidth }));
          const [scroller, kept] = [
            (await region.boundingBox())!,
            (await page.getByRole("group", { name: "Kept, Manual" }).boundingBox())!,
          ];
          expect(Math.abs(kept.x - scroller.x)).toBeLessThanOrEqual(1); // the region's border
          return kept;
        };
        if (width >= 800) {
          const kept = await keptIsFixed();
          expect((await last.boundingBox())!.x).toBeGreaterThanOrEqual(kept.x + kept.width);
        }

        const before = await boxes();
        const toggle = page.getByRole("button", { name: "Toggle side panel" });
        const panel = page.getByRole("complementary", { name: "Removed" });
        await toggle.click();
        await page.getByRole("button", { name: "Removed", exact: true }).click();
        await expect(panel.getByRole("heading", { name: "Removed records" })).toBeVisible();
        if (width >= 800) {
          await fits();
          const after = await boxes();
          expect(after.map((box) => box.y)).toEqual(before.map((box) => box.y));
          expect(after[0].x).toBe(before[0].x);
          await keptIsFixed();
          const content = (await region.boundingBox())!;
          expect(content.width + 2 * 12).toBeGreaterThanOrEqual(480); // the page's padding is part of it
          await toggle.click();
        } else {
          await panel.getByRole("button", { name: "Close", exact: true }).click();
        }
        await expect(panel).toBeHidden();
        expect(await boxes()).toEqual(before);
        await context.close();
      });
    }
  });
}
