/**
 * Extraction reopen UI E2E (HITL Option C, mirror of qa-reopen).
 *
 * Same Option C mechanic as `qa-reopen.ui.e2e.ts`, but on the extraction
 * page (data-extraction template, not Quality Assessment). Drives:
 *   1. A run advanced through EXTRACT → CONSENSUS → FINALIZED.
 *   2. The extraction page renders the "Published" badge + the
 *      "Reopen for revision" button (because no active run remains).
 *   3. Clicking the button asks first, then calls `/runs/{id}/reopen`; the
 *      new run lands in EXTRACT, and the page now shows the "Revision" badge
 *      keyed off `run.parameters.parent_run_id`.
 *   4. The published values stand beside the questions; "Keep all" records them
 *      as the caller's own decisions, and they survive a reload.
 *
 * Skips when env doesn't include an article+template ready for
 * extraction.
 */

import { expect, test } from "@playwright/test";

import { contractValue, FIELD_SHAPE_COLUMNS, type FieldShape } from "../_fixtures/field-values";
import { authHeaders, parseEnvelope } from "../_fixtures/api";
import { loginViaUi, resolveAuthToken } from "../_fixtures/auth";
import { createTraceId, loadE2EEnv, missingEnvKeys } from "../_fixtures/env";
import { fillRequiredFieldsAndFinalize } from "../_fixtures/hitl-finalize";
import {
  adminDelete,
  adminSelect,
  resolveActiveExtractionTemplateId,
} from "../_fixtures/supabase-admin";

interface RunSummaryResponse {
  id: string;
  stage: string;
}

test.describe("Extraction reopen UI flow", () => {
  test("finalize → Published badge + Reopen button → Revision badge", async ({
    page,
    request,
  }) => {
    // Publish, reopen, keep and reload in one flow.
    test.setTimeout(60_000);
    const required = missingEnvKeys([
      "E2E_USER_EMAIL",
      "E2E_USER_PASSWORD",
      "E2E_PROJECT_ID",
      "E2E_ARTICLE_ID",
    ]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);

    const env = loadE2EEnv();
    await loginViaUi(page);
    const token = await resolveAuthToken(page);
    const traceId = createTraceId("e2e-extraction-reopen");
    const templateId = await resolveActiveExtractionTemplateId(env.projectId!);

    // Reset extraction-kind runs for the triple so the run we create below
    // is the one the page latches onto. /hitl/sessions also seeds instances
    // (idempotent), but afterward it leaves a pending run that would
    // outrank the finalized one we're about to build — so we reset, then
    // open the session purely for instance seeding.
    await adminDelete(
      "extraction_runs",
      `project_id=eq.${env.projectId}&article_id=eq.${env.articleId}&kind=eq.extraction`,
    );
    await request.post(`${env.apiUrl}/api/v1/hitl/sessions`, {
      headers: authHeaders(token, traceId),
      data: {
        kind: "extraction",
        project_id: env.projectId,
        article_id: env.articleId,
        project_template_id: templateId,
      },
      timeout: 30000,
    });
    // Drop the pending run that hitl/sessions just created — the test
    // intentionally builds its own run lifecycle below.
    await adminDelete(
      "extraction_runs",
      `project_id=eq.${env.projectId}&article_id=eq.${env.articleId}&kind=eq.extraction`,
    );

    // Resolve a (instance, field) coordinate. Iterate until we find an
    // entity_type that actually has fields.
    const instances = await adminSelect<{ id: string; entity_type_id: string }>(
      "extraction_instances",
      `select=id,entity_type_id&template_id=eq.${templateId}&article_id=eq.${env.articleId}&limit=50`,
    );
    test.skip(
      instances.length === 0,
      "No extraction_instances seeded — needs an article with extraction set up",
    );

    let instance: { id: string; entity_type_id: string } | null = null;
    let field: FieldShape | null = null;
    for (const inst of instances) {
      const fs = await adminSelect<FieldShape>(
        "extraction_fields",
        `select=${FIELD_SHAPE_COLUMNS}&entity_type_id=eq.${inst.entity_type_id}&limit=1`,
      );
      if (fs.length > 0) {
        instance = inst;
        field = fs[0];
        break;
      }
    }
    test.skip(!instance || !field, "No (instance, field) coordinate available");
    if (!instance || !field) throw new Error("No (instance, field) coordinate — test.skip should have exited");

    // Build a run, drive it to FINALIZED so the page lands in the
    // "no active run, but a finalized one exists" state.
    const createRes = await request.post(`${env.apiUrl}/api/v1/runs`, {
      headers: authHeaders(token, traceId),
      data: {
        project_id: env.projectId,
        article_id: env.articleId,
        project_template_id: templateId,
      },
      timeout: 15000,
    });
    expect(createRes.ok()).toBeTruthy();
    const run = (await parseEnvelope<RunSummaryResponse>(createRes)).data;

    for (const stage of ["extract", "consensus"] as const) {
      const adv = await request.post(
        `${env.apiUrl}/api/v1/runs/${run.id}/advance`,
        {
          headers: authHeaders(token, traceId),
          data: { target_stage: stage },
          timeout: 15000,
        },
      );
      expect(adv.ok()).toBeTruthy();
    }

    // Publish via manual_override so PublishedState gets a row.
    const consensusRes = await request.post(
      `${env.apiUrl}/api/v1/runs/${run.id}/consensus`,
      {
        headers: authHeaders(token, traceId),
        data: {
          instance_id: instance.id,
          field_id: field.id,
          mode: "manual_override",
          value: { value: contractValue(field, "extraction-reopen-seed") },
          rationale: "E2E reopen seed",
        },
        timeout: 15000,
      },
    );
    expect(consensusRes.ok()).toBeTruthy();

    // Completeness gate (ADR-0009): the seed coord above is published; fill the
    // remaining required fields, then finalize so the parent reaches FINALIZED.
    await fillRequiredFieldsAndFinalize(request, {
      apiUrl: env.apiUrl,
      token,
      traceId,
      runId: run.id,
      templateId,
      articleId: env.articleId!,
    });

    // Visit the extraction page. The RunStatus chip in RunHeader should show
    // the Finalized node as current once the finalized run loads.
    await page.goto(
      `${env.frontendUrl}/projects/${env.projectId}/extraction/${env.articleId}`,
    );
    // Wait for the page to load (back button is always present).
    await expect(
      page.getByRole("button", { name: /^back$/i }).first(),
    ).toBeVisible({ timeout: 30000 });
    // The current stage node carries data-testid="run-stage-current" and
    // contains the "Finalized" label.
    await expect(
      page.getByTestId("run-stage-current").filter({ hasText: /finalized/i }),
    ).toBeVisible({ timeout: 20000 });

    // Reopen is exposed in the overflow Menu (MoreHorizontal trigger
    // aria-label = "More options").
    const moreMenu = page.getByRole("button", { name: /more options/i });
    await expect(moreMenu).toBeVisible({ timeout: 10000 });
    await moreMenu.click();
    const reopenItem = page.getByRole("menuitem", { name: /reopen/i });
    await expect(reopenItem).toBeVisible();
    await reopenItem.click();
    const question = page.getByRole("alertdialog");
    await expect(question).toContainText(/leaves the export until it is published again/i);
    await question.getByRole("button", { name: "Reopen", exact: true }).click();

    // After reopen the sub-header banner shows the Revision badge
    // (HITLPublishedBanner) once the new run loads.
    await expect(page.getByTestId("extraction-revision-badge")).toBeVisible({
      timeout: 20000,
    });

    // Sanity via API: the latest non-terminal run for this triple has
    // parent_run_id pointing at the original.
    const newRuns = await adminSelect<{
      id: string;
      stage: string;
      parameters: Record<string, unknown> | null;
    }>(
      "extraction_runs",
      `select=id,stage,parameters&article_id=eq.${env.articleId}&template_id=eq.${templateId}` +
        `&stage=in.(pending,extract,consensus)&order=created_at.desc&limit=1`,
    );
    expect(newRuns.length).toBe(1);
    expect(newRuns[0].id).not.toBe(run.id);
    expect(newRuns[0].stage).toBe("extract");
    expect(
      (newRuns[0].parameters as Record<string, unknown>).parent_run_id,
    ).toBe(run.id);

    // Nobody has answered the new run yet; one click keeps what was published.
    const ownDecisions = () =>
      adminSelect<{ id: string }>(
        "extraction_reviewer_decisions",
        `select=id&run_id=eq.${newRuns[0].id}`,
      );
    expect(await ownDecisions()).toHaveLength(0);
    const keepAll = page.getByTestId("keep-all-published");
    await expect(keepAll).toBeVisible();
    await keepAll.click();
    await expect(keepAll).toBeHidden({ timeout: 20000 });
    expect((await ownDecisions()).length).toBeGreaterThan(0);
    await page.reload();
    await expect(page.getByTestId("extraction-revision-badge")).toBeVisible({ timeout: 20000 });
    await expect(keepAll).toBeHidden();
  });
});
