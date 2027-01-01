/**
 * A manager brings a colleague in: the invitation waits on the colleague's Projects page, Accept
 * opens the project, a member may leave, and the only manager may not.
 */
import { expect, test } from "@playwright/test";

import { loginViaUi, loginViaUiAs } from "../_fixtures/auth";
import { missingEnvKeys } from "../_fixtures/env";
import { FIXTURE_PASSWORD, REVIEWER_C_EMAIL } from "../_fixtures/fixture-ids";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";

test.describe("Team", () => {
  test.beforeEach(() => {
    const required = missingEnvKeys(["E2E_USER_EMAIL", "E2E_USER_PASSWORD", "E2E_SUPABASE_SERVICE_ROLE_KEY"]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
  });
  test.afterEach(removeMade);

  test("invite, accept, leave", async ({ page, browser }) => {
    const name = uniqueName("team");
    await loginViaUi(page);
    const projectId = await createProject(page, name);
    await page.goto(`/projects/${projectId}?tab=settings&section=team`);

    // The only manager: nobody would be left to run the project.
    await expect(page.getByRole("button", { name: "Leave project" })).toBeDisabled();

    // Capital letters are the same address.
    await page.getByRole("textbox", { name: "Email" }).fill(REVIEWER_C_EMAIL.toUpperCase());
    await page.getByRole("button", { name: "Create invitation" }).click();
    const text = page.getByRole("textbox", { name: "Text to send" });
    await expect(text).toHaveValue(new RegExp(`Project: ${name}`));
    await expect(text).toHaveValue(new RegExp(`Sign in with ${REVIEWER_C_EMAIL}`));

    const context = await browser.newContext();
    made.windows.add(context);
    const colleague = await context.newPage();
    await loginViaUiAs(colleague, REVIEWER_C_EMAIL, FIXTURE_PASSWORD);
    await expect(colleague.getByText(/invites you as Reviewer/).first()).toBeVisible();
    await colleague.getByRole("button", { name: `Accept the invitation to ${name}` }).click();
    await expect(colleague).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=overview`));

    // A reviewer reads the team, and is offered nothing that the server would refuse.
    await colleague.goto(`/projects/${projectId}?tab=settings&section=team`);
    await expect(colleague.getByText("Only managers change the team")).toBeVisible();
    await expect(colleague.getByRole("button", { name: /^(Remove|Change the role of) / })).toHaveCount(0);
    await expect(colleague.getByRole("button", { name: "Create invitation" })).toHaveCount(0);

    // The manager sees the colleague as a member, and no invitation that waits.
    await page.reload();
    await expect(page.getByRole("button", { name: "Remove E2E Reviewer Cora" })).toBeAttached();
    await expect(page.getByRole("button", { name: `Copy invitation for ${REVIEWER_C_EMAIL}` })).toHaveCount(0);

    await colleague.getByRole("button", { name: "Leave project" }).click();
    await colleague.getByRole("alertdialog").getByRole("button", { name: "Leave project" }).click();
    await expect(colleague).toHaveURL(/\/$/);
    await expect(colleague.getByRole("link", { name })).toHaveCount(0);
  });
});
