---
status: stable
last_reviewed: 2026-12-24
owner: '@raphaelfh'
---

> **Status:** Stable · Last reviewed: 2026-12-24 · Owner: @raphaelfh

# Frontend E2E Suite

This directory contains robust end-to-end coverage for the app's active flows.

## Projects

- `local-api`: API-driven Playwright specs under `frontend/e2e/flows`.
- `local-ui`: UI-driven Playwright specs for authentication/navigation.
- `local-hitl`: serial HITL-stateful specs (`qa-*`, extraction edit/reopen, `hitl-*`); the `testMatch` lists live in `playwright.config.ts`.

## File Structure

- `_fixtures/`: reusable helpers (`auth`, `api`, `env`, `fixture-ids`, `supabase-admin`, `ensure-fixtures`, `registry`, `new-project`, HITL and screening seeders).
- `flows/`: local deterministic scenarios.

## Environment Variables

Core:

- `E2E_FRONTEND_URL` (default: `http://127.0.0.1:8080`)
  - Port 8080 is owned by the main checkout. A concurrent git worktree
    must serve Vite somewhere else (`npm run dev -- --port 8090`) and
    point `E2E_FRONTEND_URL` at it.
  - Any `http://localhost:<port>` / `http://127.0.0.1:<port>` origin
    passes the backend CORS preflight while the backend runs with
    `DEBUG=true` (`Settings.cors_origin_regex`), so a non-default port
    needs no `CORS_ORIGINS` edit. Outside DEBUG only the explicit
    allow-list applies — production is unchanged.
  - If you do hit a rejected preflight, the symptom is misleading: no
    CORS error surfaces, the page just never reaches ready and the spec
    skips for an unrelated-looking reason. Check that the backend is on
    `DEBUG=true` before debugging the test.
- `E2E_API_URL` (default: `http://127.0.0.1:8000`)
- `E2E_AUTH_TOKEN` (optional if UI login is used)
- `E2E_USER_EMAIL`, `E2E_USER_PASSWORD` (required for UI login fallback)
- `E2E_RATE_LIMIT_TOKEN` (dedicated token used only by the burst/rate-limit
  test so it does not exhaust the primary user's bucket)

Dataset identifiers:

- `E2E_PROJECT_ID`
- `E2E_ARTICLE_ID`
- `E2E_SCHEMA_ID` or `E2E_SCHEMA_VERSION_ID`
- `E2E_TARGET_ID`
- `E2E_ITEM_ID`
- `E2E_TEMPLATE_ID`, `E2E_ENTITY_TYPE_ID` — **legacy**, read only by
  `extraction-observability.e2e.ts` (which matches no Playwright project,
  so it runs only via `test:e2e:baseline`). Local flows under `flows/` auto-resolve the
  active extraction template + a childless root section at test runtime
  (see `supabase-admin.ts#resolveActiveExtractionTemplateId`) so the
  suite survives backend pytest's reseed of CHARMS / PROBAST.

Service-role utilities:

- `E2E_SUPABASE_URL`
- `E2E_SUPABASE_SERVICE_ROLE_KEY`

Optional Zotero:

- `E2E_ZOTERO_USER_ID`
- `E2E_ZOTERO_API_KEY`
- `E2E_ZOTERO_LIBRARY_TYPE`

## Commands

- Local full suite: `npm run test:e2e:local`

## Coverage Matrix

- `auth.e2e.ts`: login happy path + invalid credential guard.
- `projects.e2e.ts`: authenticated navigation and project route checks.
- `articles.e2e.ts`: export validation (input guards + sync/async paths).
- `articles-export.e2e.ts`: async export lifecycle and cancel/delete endpoints.
- `zotero.e2e.ts`: invalid payload handling + optional credentials/connection flow.
- `extraction.e2e.ts`: extraction fullscreen route + model/section API runs.
- `hitl-run-lifecycle.api.e2e.ts`, `hitl-ai-proposal.api.e2e.ts`, `hitl-config.api.e2e.ts`, `qa-*.e2e.ts`: run, review, consensus and evidence flows (`local-hitl`).
- `settings-connections.e2e.ts`: Integrations tab + AI connection lifecycle (providers, create, verify, delete).
- `cross-cutting.e2e.ts`: envelope, auth, status code semantics, and rate-limit.

## Troubleshooting

- If local tests fail at startup, ensure backend/front are healthy and migrations are applied.
- If async export tests fail with `503`, Redis/Celery queue is unavailable; start worker stack.
- If a HITL happy path fails at the review queue, ensure the service-role seed variables are set.

## Verifying production

There is deliberately no Playwright suite pointed at production. Prod is
verified by `.github/workflows/post-deploy-smoke.yml`, which runs on every
push to `main` and every 6h: reachability (`/health`, frontend, CORS), the
deployed-commit assertion, and an authenticated read-only probe. A suite that
drives prod would have to write there — the deleted `remote/smoke-remote.e2e.ts`
dispatched a real AI extraction, burning LLM budget and leaving a run behind on
every execution, and it had never run in CI (no secrets were ever provisioned).
