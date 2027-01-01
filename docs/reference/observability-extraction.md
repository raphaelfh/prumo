---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Extraction Observability

> Structured events and timings for the extraction stack. Glossary:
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

## End-to-end and database timings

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

### Service phase timings

- `backend/app/services/ai_extraction/service.py`
- `backend/app/services/ai_extraction/_batch.py`

Captured in `phase_durations_ms`: `assemble_prompt`, `fetch_entity_type`
(`fetch_child_entity_types` in a batch), `extract_and_record` (the model call and
its writes) and `complete_run`.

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
5. Look for `db_duration_ms` hotspots across repositories.

## Known trade-offs

- Service-level DB timing is based on application-side wall time, not database execution plan.
- Remote Supabase baseline can vary by network and platform load.
- More logging increases payload volume; keep ingestion and retention configured accordingly.
