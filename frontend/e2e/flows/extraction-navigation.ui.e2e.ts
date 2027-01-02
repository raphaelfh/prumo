import { Page, expect, test } from "@playwright/test";

import { loginViaUi } from "../_fixtures/auth";
import { watchConsoleErrors } from "../_fixtures/console-errors";
import { loadE2EEnv, missingEnvKeys } from "../_fixtures/env";

const REQUIRED = ["E2E_USER_EMAIL", "E2E_USER_PASSWORD", "E2E_PROJECT_ID", "E2E_ARTICLE_ID"];

async function waitForBackButton(page: Page): Promise<void> {
  const backButton = page.getByRole("button", { name: /^back$/i }).first();
  await expect(backButton).toBeVisible({ timeout: 15000 });
}

// These tests share a single project + article + template so we run them
// serially per worker to avoid Supabase auth rate-limit and ErrorBoundary
// races when multiple parallel logins hit the same user account at once.
test.describe.configure({ mode: "serial" });

test.describe("Extraction page navigation", () => {
  test("Back button returns to project view with extraction tab active", async ({ page }) => {
    const missing = missingEnvKeys(REQUIRED);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    const env = loadE2EEnv();
    await loginViaUi(page);
    await page.goto(`${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`);

    await waitForBackButton(page);
    const backButton = page.getByRole("button", { name: /^back$/i }).first();
    await backButton.click();

    // Project view should load; URL must drop /extraction/<articleId>.
    await page.waitForURL(new RegExp(`/projects/${env.projectId}(?!/extraction)`), { timeout: 10000 });
    expect(page.url()).not.toContain("/extraction/");
    expect(page.url()).toContain(`/projects/${env.projectId}`);
    // Tab=extraction must be set so the user lands on the extraction tab they came from.
    expect(page.url()).toContain("tab=extraction");
  });

  test("breadcrumb shows only the article title — no project crumb", async ({ page }) => {
    const missing = missingEnvKeys(REQUIRED);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    const env = loadE2EEnv();
    await loginViaUi(page);
    await page.goto(`${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`);

    await waitForBackButton(page);
    // The RunHeader breadcrumb renders only once the extraction view reaches
    // its `ready` state; the loading/error fallbacks render their own Back
    // button (which is what waitForBackButton matches). Gate on the ready-state
    // anchor before probing the breadcrumb so we never assert against a
    // transient pre-ready render where the nav is mounted-but-hidden.
    await expect(page.locator('[data-scroll-container="extraction-form"]')).toBeVisible({
      timeout: 15000,
    });
    // Run-header declutter (spec 2026-07-02): the project crumb is GONE — the
    // article title is the single identity text; project navigation lives
    // behind the Back arrow (covered by the back-button test above) and the
    // sidebar. Pin the removal so it cannot silently regress.
    const breadcrumb = page.getByRole("navigation", { name: /breadcrumb/i });
    await expect(breadcrumb).toBeVisible({ timeout: 5000 });
    await expect(breadcrumb.getByText("E2E Test Project")).toHaveCount(0);
  });

  test("direct refresh on extraction URL preserves location and re-renders", async ({ page }) => {
    const missing = missingEnvKeys(REQUIRED);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    const env = loadE2EEnv();
    await loginViaUi(page);
    const extractionUrl = `${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`;
    await page.goto(extractionUrl);

    await waitForBackButton(page);
    await page.reload();
    expect(page.url()).toBe(extractionUrl);
    await waitForBackButton(page);
  });

  test("authenticated user lands on extraction page without unexpected console errors", async ({
    page,
  }) => {
    const missing = missingEnvKeys(REQUIRED);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    const env = loadE2EEnv();
    const watcher = watchConsoleErrors(page);

    await loginViaUi(page);
    await page.goto(`${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`);

    // Loading and failing show a Back button too; the questions are there only once all was read.
    await expect(page.locator("tr[data-field-row]").first()).toBeVisible({ timeout: 15000 });

    watcher.assertNone();
  });

  test("unknown article id under valid project shows extraction empty/error state, not blank", async ({
    page,
  }) => {
    const missing = missingEnvKeys(["E2E_USER_EMAIL", "E2E_USER_PASSWORD", "E2E_PROJECT_ID"]);
    test.skip(missing.length > 0, `Missing required env: ${missing.join(", ")}`);

    const env = loadE2EEnv();
    await loginViaUi(page);
    await page.goto(
      `${env.frontendUrl}/projects/${env.projectId}/extraction/00000000-0000-0000-0000-000000000000`
    );

    // The page must render *something* (back button or an explicit error/empty state),
    // never an indefinitely blank document.
    const backOrError = page
      .getByRole("button", { name: /^back$/i })
      .or(page.getByText(/not found|unable|error/i));
    await expect(backOrError.first()).toBeVisible({ timeout: 15000 });
  });
});
