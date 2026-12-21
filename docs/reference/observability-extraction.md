---
status: stable
last_reviewed: 2026-12-21
owner: '@raphaelfh'
---

> **Status:** Stable · Last reviewed: 2026-12-21 · Owner: @raphaelfh

# Extraction Observability

> Structured events and timings for the extraction stack. The pre-rename
> `evaluation_*` metric and event names (`evaluation_duration_metric`,
> `evaluation_publish_conflict`, queue-backlog alerts) have no emitter in
> `backend/app` any more and were removed from this page. Glossary:
> [extraction-hitl-architecture.md](./extraction-hitl-architecture.md).

## Article-text assembly events

`extraction.assembly` is emitted by `build_prompt_input`
(`app/services/extraction_prompt_input.py`) each time it assembles the
article text passed to the LLM:

| Field | Meaning |
|-------|---------|
| `total_blocks` | Persisted blocks of the article's latest PDF. |
| `included_blocks` | Blocks kept by `assemble_for_model` under `LLM_ASSEMBLY_BUDGET_TOKENS`. |
| `truncated` | Whether IMRaD whole-section dropping removed any section. |
| `est_tokens` | Token estimate of the assembled text (block refs included). |

The prompt is always assembled from blocks (ADR-0013 Amendment 2026-10); the
stored `content_markdown` is never sent as the prompt. Suggested query: filter
`event_name=extraction.assembly`, group by `truncated` to track how often the
budget drops sections.

## Extraction E2E and database observability

## Goal

Measure extraction behavior end to end (browser -> API -> service -> database), capturing:

- latency by extraction phase
- latency of critical database operations
- correlated errors with `trace_id` and `extraction_run_id`

## E2E suite

- Test file: `frontend/e2e/extraction-observability.e2e.ts`
- Runner: Playwright (`playwright.config.ts`)
- Script:

```bash
npm run test:e2e:baseline
```

## Required environment variables

The baseline test needs real credentials and IDs:

- `E2E_FRONTEND_URL`
- `E2E_API_URL`
- `E2E_USER_EMAIL`
- `E2E_USER_PASSWORD`
- `E2E_PROJECT_ID`
- `E2E_ARTICLE_ID`
- `E2E_TEMPLATE_ID`
- `E2E_ENTITY_TYPE_ID`

Optional database validation through Supabase REST:

- `E2E_SUPABASE_URL`
- `E2E_SUPABASE_SERVICE_ROLE_KEY`

## Instrumented points

### Request/flow correlation

- `frontend/integrations/api/client.ts` sends `X-Trace-Id`.
- extraction endpoints reuse `request.state.trace_id`.

### Endpoint timings

- `backend/app/api/v1/endpoints/section_extraction.py`

Captured:

- endpoint total duration
- commit latency
- rollback latency when errors happen

### Service phase timings

- `backend/app/services/ai_extraction/service.py`
- `backend/app/services/ai_extraction/_batch.py`

Captured phases include:

- PDF download
- PDF text extraction
- template/entity loading
- LLM call
- suggestion/model persistence
- run completion update

### Database operation timings

- `backend/app/repositories/base.py`
- `backend/app/repositories/extraction_repository.py`
- `backend/app/repositories/extraction_run_repository.py`

Captured:

- create/update/delete latency
- critical extraction queries latency
- extraction run state update latency

## How to inspect results

1. Run baseline suite.
2. Collect `trace_id` from test annotations/log output.
3. Filter backend logs by `trace_id`.
4. Confirm `extraction_runs.results.phase_durations_ms`.
5. Compare:
   - `endpoint_duration_ms` vs sum of service phases
   - `db_duration_ms` hotspots across repositories

## Latest baseline snapshot (remote Supabase)

- test command: `npm run test:e2e:baseline`
- browser login: success
- extraction API status:
  - models endpoint: `200`
  - sections endpoint: `200`
- measured API latency (wall time from Playwright):
  - model extraction request: `~4675ms`
  - section extraction request: `~6054ms`
- correlated trace example emitted by test:
  - `trace_id=e2e-1777177797717-e5e7f3ec`

Operational note:

- when backend process is running with stale environment/runtime state, extraction can fail with storage errors; restarting backend restored consistent storage behavior in this environment.
- startup hardening added: backend now validates storage bucket `articles` reachability during startup and exposes readiness in `/health.checks`.

Latest post-hardening run:

- `trace_id=e2e-1777177996727-b12b5eed`
- `model_status=200`, `model_api_ms=9219`
- `section_status=200`, `section_api_ms=8154`

## Known trade-offs

- Service-level DB timing is based on application-side wall time, not database execution plan.
- Remote Supabase baseline can vary by network and platform load.
- More logging increases payload volume; keep ingestion and retention configured accordingly.

## Next optimization steps

1. Add SQL-level `statement_timeout` and lock timeout configuration.
2. Export structured logs to centralized observability (OTel/APM).
3. Build percentile dashboards (`p50/p95/p99`) per extraction phase and DB operation.
