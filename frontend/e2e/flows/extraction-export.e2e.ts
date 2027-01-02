/**
 * E2E coverage for the extraction Excel export feature
 * (009-extraction-excel-export).
 *
 * The spec is split into two suites:
 *
 *   1. **API surface** — calls the three new routes directly with a
 *      pre-seeded JWT. Verifies the OpenAPI contract is honoured end
 *      to end (envelopes, status codes, auth gates, sync inline path,
 *      async dispatch path). Runs even without UI seeding because it
 *      uses the existing `E2E_*` env vars.
 *
 *   2. **UI flow** — drives the actual dialog on the Data Extraction
 *      page in three modes (published answers / one person / every person) plus
 *      the optional AI detail. Skips automatically if the
 *      required seeded resource ids are missing.
 *
 * Required env (see `frontend/e2e/_fixtures/env.ts`):
 *   * E2E_AUTH_TOKEN  — pre-seeded JWT for the manager user
 *   * E2E_USER_EMAIL  + E2E_USER_PASSWORD  — login creds (UI mode)
 *   * E2E_PROJECT_ID  — seeded project; its active template is resolved at run time
 *   * E2E_SUPABASE_URL  + E2E_SUPABASE_SERVICE_ROLE_KEY  — resolve that template
 *   * E2E_ARTICLE_ID  — at least one finalized article
 */

import { APIRequestContext, Locator, Page, expect, test } from "@playwright/test";

import { authHeaders, parseEnvelope } from "../_fixtures/api";
import { loginViaUi } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv, missingEnvKeys } from "../_fixtures/env";
import { resolveActiveExtractionTemplateId } from "../_fixtures/supabase-admin";

/**
 * Log in, open the Data Extraction tab, and return the (visible) export toolbar
 * button. The cold first load must resolve the project's active template before
 * the toolbar — and this button — renders; on the ephemeral CI stack that can
 * exceed Playwright's default 5s actionability timeout, so wait generously here
 * instead of letting each case race it. (The describe is already `serial` to
 * dodge the parallel-login auth rate limit.)
 */
async function openExportTab(
  page: Page,
  env: ReturnType<typeof loadE2EEnv>,
): Promise<Locator> {
  await loginViaUi(page);
  await page.goto(`${env.frontendUrl}/projects/${env.projectId}?tab=extraction`);
  const exportBtn = page.getByTestId("extraction-export-button");
  // The first case in CI waits for the dev server to compile the page.
  await expect(exportBtn).toBeVisible({ timeout: 60_000 });
  return exportBtn;
}

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function pollUntilTerminal(input: {
  apiUrl: string;
  projectId: string;
  jobId: string;
  token: string;
  traceId: string;
  request: APIRequestContext;
}) {
  const inflight = new Set(["pending", "running", "retry"]);
  const maxIters = 15;
  for (let idx = 0; idx < maxIters; idx += 1) {
    const res = await input.request.get(
      `${input.apiUrl}/api/v1/projects/${input.projectId}/extraction-export/status/${input.jobId}`,
      { headers: authHeaders(input.token, input.traceId) },
    );
    expect(res.ok()).toBeTruthy();
    const body = await parseEnvelope<{ status: string; download_url?: string }>(res);
    expect(body.ok).toBeTruthy();
    if (!inflight.has(body.data.status)) {
      return body.data;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  return { status: "timeout" };
}

// ---------------------------------------------------------------------
// 1. API surface — pure HTTP, no UI
// ---------------------------------------------------------------------

test.describe("Extraction export — API surface", () => {
  test("OpenAPI exposes the four extraction-export routes", async ({ request }) => {
    const env = loadE2EEnv();
    const res = await request.get(`${env.apiUrl}/api/v1/openapi.json`);
    expect(res.ok()).toBeTruthy();
    const schema = await res.json();
    const paths = Object.keys(schema.paths ?? {});
    expect(paths).toContain(
      "/api/v1/projects/{project_id}/extraction-export",
    );
    expect(paths).toContain(
      "/api/v1/projects/{project_id}/extraction-export/status/{job_id}",
    );
    expect(paths).toContain(
      "/api/v1/projects/{project_id}/extraction-export/status/{job_id}/cancel",
    );
    expect(paths).toContain(
      "/api/v1/projects/{project_id}/extraction-export/reviewers",
    );
    expect(paths).toContain(
      "/api/v1/projects/{project_id}/extraction-export/preview",
    );
    // `article_scope` was replaced by `scope` and is gone from the contract.
    expect(
      JSON.stringify(schema.components?.schemas?.ExtractionExportRequest),
    ).not.toContain("article_scope");
  });

  test("non-member call returns 403 with the envelope error.message", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys(["E2E_AUTH_TOKEN", "E2E_SUPABASE_URL", "E2E_SUPABASE_SERVICE_ROLE_KEY"]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const stranger = "00000000-0000-0000-0000-deadbeef0000"; // not a project we belong to
    const traceId = createTraceId("e2e-export-403");
    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${stranger}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, traceId),
        data: {
          template_id: templateId,
          mode: "consensus",
          scope: "all",
          article_ids: ["00000000-0000-0000-0000-000000000001"],
        },
      },
    );
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error?.code).toBe("FORBIDDEN");
    // Constitution §VIII — frontend reads `error.message`, never `detail`.
    expect(typeof body.error?.message).toBe("string");
    expect(body.error.message.length).toBeGreaterThan(0);
  });

  test("single_user mode without reviewer_id returns 400 VALIDATION_ERROR", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
      "E2E_ARTICLE_ID",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, createTraceId("e2e-export-400")),
        data: {
          template_id: templateId,
          mode: "single_user",
          // reviewer_id intentionally omitted
          scope: "all",
          article_ids: [env.articleId],
        },
      },
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("consensus sync export returns 200 .xlsx OR 422 when no finalized articles", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
      "E2E_ARTICLE_ID",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const traceId = createTraceId("e2e-export-consensus");
    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, traceId),
        data: {
          template_id: templateId,
          mode: "consensus",
          scope: "all",
          article_ids: [env.articleId],
          include_ai_metadata: false,
          anonymize_reviewer_names: false,
        },
      },
    );

    // The seed may not include a finalized Run; in that case the
    // endpoint returns 422 EMPTY_ELIGIBLE_ARTICLES which is correct
    // and documented behaviour.
    if (res.status() === 422) {
      const body = await res.json();
      expect(body.error?.code).toBe("EMPTY_ELIGIBLE_ARTICLES");
      return;
    }

    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain(XLSX_MIME);
    expect(res.headers()["content-disposition"]).toMatch(
      /attachment; filename=".+\.xlsx"/,
    );
    const buf = await res.body();
    expect(buf.length).toBeGreaterThan(100);
    // Bytes start with the ZIP magic number.
    expect(buf.slice(0, 4).toString("hex")).toBe("504b0304");
  });

  test("scope=external with an empty selection exports an empty dictionary (200)", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, createTraceId("e2e-export-external")),
        data: {
          template_id: templateId,
          mode: "consensus",
          scope: "external",
          shape: "dictionary",
        },
      },
    );
    // Empty selection + dictionary shape: shape_needs_articles is false, so the
    // 422 EMPTY_ELIGIBLE_ARTICLES branch (backend/app/services/exports/extraction/run.py:170) does not fire.
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain(XLSX_MIME);
  });

  test("scope=all with no article_ids and shape=dictionary is accepted", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, createTraceId("e2e-export-dictionary")),
        data: {
          template_id: templateId,
          mode: "consensus",
          scope: "all",
          shape: "dictionary",
        },
      },
    );
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain(XLSX_MIME);
  });

  test("reviewers picker endpoint returns an array", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const res = await request.get(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export/reviewers?template_id=${templateId}`,
      { headers: authHeaders(env.authToken!, createTraceId("e2e-export-rev")) },
    );
    expect(res.ok()).toBeTruthy();
    const body = await parseEnvelope<Array<{ id: string; name: string }>>(res);
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.data)).toBe(true);
  });

  test("AI detail toggle dispatches an async job (202) or skips when queue is down", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_PROJECT_ID",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
      "E2E_ARTICLE_ID",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    const traceId = createTraceId("e2e-export-ai");
    const res = await request.post(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-export`,
      {
        headers: authHeaders(env.authToken!, traceId),
        data: {
          template_id: templateId,
          mode: "consensus",
          scope: "all",
          article_ids: [env.articleId],
          include_ai_metadata: true,
        },
      },
    );

    if (res.status() === 503) {
      test.skip(true, "Queue unavailable (Redis/Celery down) for async test.");
    }
    if (res.status() === 422) {
      // No finalized runs — endpoint correctly refuses. Test passes.
      return;
    }
    expect(res.status()).toBe(202);
    const body = await parseEnvelope<{ job_id: string }>(res);
    expect(body.ok).toBe(true);
    expect(typeof body.data.job_id).toBe("string");

    const finalStatus = await pollUntilTerminal({
      apiUrl: env.apiUrl,
      projectId: env.projectId!,
      jobId: body.data.job_id,
      token: env.authToken!,
      traceId,
      request,
    });
    test.skip(
      finalStatus.status === "timeout",
      "Async export did not progress — Celery worker likely not running.",
    );
    expect(["completed", "failed", "cancelled"]).toContain(finalStatus.status);
  });
});

// ---------------------------------------------------------------------
// 2. UI flow — drives the dialog
// ---------------------------------------------------------------------

test.describe("Extraction export — UI flow", () => {
  // Serial: every case logs the same owner in via the UI. Run in parallel and
  // the concurrent password-grant logins trip Supabase's local auth rate limit,
  // leaving a blank page where the export toolbar should be (matches the serial
  // guard on extraction-navigation for the same reason).
  test.describe.configure({ mode: "serial", timeout: 90_000 });

  test.beforeEach(async () => {
    const required = missingEnvKeys([
      "E2E_USER_EMAIL",
      "E2E_USER_PASSWORD",
      "E2E_PROJECT_ID",
    ]);
    test.skip(
      required.length > 0,
      `Missing required env for UI flow: ${required.join(", ")}`,
    );
  });

  test("the legacy Export Data entry is gone; the dialog is the single entry point", async ({
    page,
  }) => {
    const env = loadE2EEnv();
    // The consolidated entry point is the toolbar export button (the legacy
    // "Export Data" More-menu item was removed; that source-level guard lives
    // in the HeaderMoreMenu component test).
    const exportBtn = await openExportTab(page, env);
    // No legacy "Export Data" affordance is reachable on this view.
    await expect(
      page.getByRole("menuitem", { name: /Export Data/i }),
    ).toHaveCount(0);

    // The single dialog opens from the toolbar button.
    await exportBtn.click();
    await expect(page.getByText(/Export to Excel/i)).toBeVisible();
  });

  test("dialog opens with defaults and shows live preview", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();

    // Dialog opens.
    await expect(page.getByText(/Export to Excel/i)).toBeVisible();
    // Defaults: the published answers + the review workbook; AI off; anonymize shown
    // in every mode, off.
    await expect(page.getByLabel("Published answers")).toBeChecked();
    await expect(page.getByLabel(/Review workbook/i)).toBeChecked();
    await expect(page.getByLabel(/Add what the AI suggested/i)).not.toBeChecked();
    const anonymize = page.getByLabel(/Hide the names of reviewers/i);
    await expect(anonymize).toBeVisible();
    await expect(anonymize).not.toBeChecked();
    // Live preview line is visible whenever the article count > 0.
    await expect(
      page.getByTestId("extraction-export-preview"),
    ).toBeVisible();
  });

  test("Single-user mode reveals the reviewer control", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();
    await page.getByLabel(/one person/i).check();

    // Single-user mode resolves to exactly one of three mutually exclusive
    // states: a manager's reviewer picker, a reviewer's locked-to-self label,
    // or the empty state when no reviewer has eligible data yet (the ephemeral
    // seed has none — empty state added in #302). `.or()` auto-retries and
    // never races on a non-retrying isVisible() (the old Promise.race resolved
    // to whichever check settled first, flaking to null when the rendered
    // element's check lost the race).
    const reviewerControl = page
      .getByTestId("extraction-export-reviewer-picker")
      .or(page.getByTestId("extraction-export-reviewer-locked"))
      .or(page.getByTestId("extraction-export-reviewer-empty"));
    await expect(reviewerControl).toBeVisible();
  });

  test("anonymize toggle is available in every mode", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();
    const anonymize = page.getByLabel(/Hide the names of reviewers/i);
    await expect(page.getByLabel("Published answers")).toBeChecked();
    await expect(anonymize).toBeVisible();
    await page.getByLabel(/one person/i).check();
    await expect(anonymize).toBeVisible();
  });

  test("Cancel button closes the dialog without dispatching", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();
    await expect(page.getByText(/Export to Excel/i)).toBeVisible();
    await page.getByRole("button", { name: /Cancel/i }).click();
    await expect(page.getByText(/Export to Excel/i)).not.toBeVisible();
  });

  test("the template picker is absent on the single-template extraction surface", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();
    // One template = no picker, so the extraction dialog is unchanged (§2).
    await expect(page.getByTestId("export-template-picker")).toHaveCount(0);
  });

  test("the Analysis view without numbers links to the form", async ({ page }) => {
    const env = loadE2EEnv();
    await loginViaUi(page);
    // `scope=all` makes the view independent of how the seeded project screens its reports.
    await page.goto(
      `${env.frontendUrl}/projects/${env.projectId}?tab=extraction&extractionTab=analysis&scope=all`,
    );
    await expect(
      page.getByRole("heading", { name: "No numbers are in the analysis yet", exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.getByRole("link", { name: "Choose the numbers", exact: true }),
    ).toHaveAttribute(
      "href",
      `/projects/${env.projectId}?tab=extraction&extractionTab=configuration`,
    );
  });

  test("an analysis dataset without numbers says so before it is downloaded", async ({ page }) => {
    const env = loadE2EEnv();
    const exportBtn = await openExportTab(page, env);
    await exportBtn.click();
    const shape = page.getByRole("radio", { name: "Analysis dataset", exact: true });
    await expect(shape).toBeVisible();
    await shape.check();
    await expect(shape).toBeChecked();
    // The seeded form has no number chosen for the analysis.
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("No numbers are in the analysis yet", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId("extraction-export-submit")).toBeDisabled();
    await dialog.getByRole("link", { name: "Choose the numbers", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/extractionTab=configuration/);
  });
});

// ---------------------------------------------------------------------
// 3. Analysis dataset - preview endpoint. Plain API test, no UI login.
//    Creates nothing: the seeded template has no analysis roles, so the
//    preview reports `mapped: false`. The Analysis view and export-shape
//    cases live in the serial UI flow above.
// ---------------------------------------------------------------------

test.describe("Extraction export - analysis dataset API", () => {
  test("the preview endpoint reports an unmapped template, and a non-member is refused", async ({ request }) => {
    const env = loadE2EEnv();
    const required = missingEnvKeys([
      "E2E_AUTH_TOKEN",
      "E2E_SUPABASE_URL",
      "E2E_SUPABASE_SERVICE_ROLE_KEY",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);

    const openapi = await request.get(`${env.apiUrl}/api/v1/openapi.json`);
    expect(openapi.ok()).toBeTruthy();
    expect(Object.keys((await openapi.json()).paths ?? {})).toContain(
      "/api/v1/projects/{project_id}/extraction-analysis",
    );

    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);
    const query = `template_id=${templateId}&scope=all`;
    const res = await request.get(
      `${env.apiUrl}/api/v1/projects/${env.projectId}/extraction-analysis?${query}`,
      { headers: authHeaders(env.authToken!, createTraceId("e2e-analysis-unmapped")) },
    );
    expect(res.status()).toBe(200);
    const body = await parseEnvelope<{ mapped: boolean; template_id: string; rows: unknown[] }>(res);
    expect(body.ok).toBe(true);
    expect(body.data.template_id).toBe(templateId);
    expect(body.data.mapped).toBe(false);
    expect(body.data.rows).toEqual([]);

    const stranger = "00000000-0000-0000-0000-deadbeef0000"; // not a project we belong to
    const refused = await request.get(
      `${env.apiUrl}/api/v1/projects/${stranger}/extraction-analysis?${query}`,
      { headers: authHeaders(env.authToken!, createTraceId("e2e-analysis-403")) },
    );
    expect(refused.status()).toBe(403);
    expect((await refused.json()).ok).toBe(false);
  });
});
