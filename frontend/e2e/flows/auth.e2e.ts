import { expect, test } from "@playwright/test";

import { loginViaUi } from "../_fixtures/auth";
import { loadE2EEnv, missingEnvKeys } from "../_fixtures/env";

test.describe("Auth UI flows", () => {
  test("renders login page and keeps user on /auth with invalid credentials", async ({ page }) => {
    const env = loadE2EEnv();
    await page.goto(`${env.frontendUrl}/auth`);

    await page.fill("#login-email", "invalid-user@example.test");
    await page.fill("#login-password", "invalid-password");
    await page.locator("form button[type='submit']").click();

    const errorAlert = page.getByTestId("auth-error").first();
    await expect(errorAlert).toBeVisible({ timeout: 10000 });
    expect(page.url()).toContain("/auth");
  });

  test("an expired e-mail link says so and offers a new one", async ({ page }) => {
    // The address Supabase sends the person to when it refuses the link.
    await page.goto("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid&sb=");

    await expect(page.getByText("This link does not work")).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Get a new link" }).click();
    await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();

    await page.goto("/auth/reset-password#error=access_denied&error_code=otp_expired&sb=");
    await page.getByRole("button", { name: "Get a new link" }).click();
    await expect(page.getByRole("heading", { name: "Reset password" })).toBeVisible();
  });

  test("logs in via UI and redirects to dashboard", async ({ page }) => {
    const required = missingEnvKeys(["E2E_USER_EMAIL", "E2E_USER_PASSWORD"]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);

    const token = await loginViaUi(page);
    expect(token.length).toBeGreaterThan(20);
    await expect(page).toHaveURL(/\/$/);
  });
});
