import { Page, expect, test } from "@playwright/test";

import { loginViaUi } from "../_fixtures/auth";
import { loadE2EEnv, missingEnvKeys } from "../_fixtures/env";

const REQUIRED = ["E2E_USER_EMAIL", "E2E_USER_PASSWORD", "E2E_PROJECT_ID", "E2E_ARTICLE_ID"];

const FORM_VIEWPORT_SELECTOR =
  '[data-scroll-container="extraction-form"] [data-radix-scroll-area-viewport]';

async function openExtractionPage(page: Page): Promise<void> {
  const env = loadE2EEnv();
  await loginViaUi(page);
  await page.goto(`${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`);
  await expect(page.getByRole("button", { name: /^back$/i }).first()).toBeVisible({
    timeout: 15000,
  });
}

async function scrollFormViewportTo(page: Page, top: number): Promise<void> {
  await page.evaluate(
    ({ selector, target }) => {
      const el = document.querySelector(selector) as HTMLElement | null;
      if (!el) throw new Error(`No element matched ${selector}`);
      el.scrollTop = target;
    },
    { selector: FORM_VIEWPORT_SELECTOR, target: top }
  );
}

async function readFormViewportScroll(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector) as HTMLElement | null;
    return el ? el.scrollTop : -1;
  }, FORM_VIEWPORT_SELECTOR);
}

async function readFormScrollRoom(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    return el ? el.scrollHeight - el.clientHeight : 0;
  }, FORM_VIEWPORT_SELECTOR);
}

test.describe.configure({ mode: "serial" });

test.describe("Extraction refresh UX (smooth update after AI)", () => {
  test("preserves form scroll across an async refresh that touches state", async ({ page }) => {
    const missing = missingEnvKeys(REQUIRED);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    await openExtractionPage(page);

    const SCROLL_TARGET = 480;
    // The questions have rendered: the form is long enough to scroll there.
    await expect.poll(() => readFormScrollRoom(page), { timeout: 15000 }).toBeGreaterThan(SCROLL_TARGET);
    await scrollFormViewportTo(page, SCROLL_TARGET);

    const beforeScroll = await readFormViewportScroll(page);
    expect(beforeScroll, "form viewport must accept the scroll").toBeGreaterThan(50);

    // The page reads the run again, as it does after an AI run: here because its read is no
    // longer fresh when the connection comes back.
    await page.clock.setFixedTime(Date.now() + 6 * 60_000);
    const refreshed = page.waitForResponse(
      (response) => response.request().method() === "GET" && /\/api\/v1\/runs\/[^/]+\/view$/.test(new URL(response.url()).pathname),
    );
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await (await refreshed).finished();
    // Two frames: what was read has been drawn.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const afterScroll = await readFormViewportScroll(page);
    expect(
      Math.abs(afterScroll - beforeScroll),
      `scroll should be preserved (before=${beforeScroll}, after=${afterScroll})`
    ).toBeLessThanOrEqual(8);
  });
  // The post-refresh "just updated" highlight is retired on the editable review
  // table (it still lights FieldInput in ExtractionFullScreen's default
  // presentation); its key-matching contract is covered by
  // frontend/test/hooks/useJustUpdatedValue.test.tsx.
});
