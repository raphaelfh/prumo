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

1. Run an extraction on the stack you want to measure.
2. Take the `X-Trace-Id` of its request from the browser network tab.
3. Filter backend logs by `trace_id`.
4. Confirm `extraction_runs.results.phase_durations_ms`.
5. Look for `db_duration_ms` hotspots across repositories.

## Known trade-offs

- Service-level DB timing is based on application-side wall time, not database execution plan.
- Timings on a remote Supabase vary by network and platform load.
- More logging increases payload volume; keep ingestion and retention configured accordingly.
