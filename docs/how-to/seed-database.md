---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Seed the database

This guide explains how to load seed data after the schema migrations run.

## What gets seeded

- **CHARMS v1.1** — global extraction template (`kind=extraction`) for
  prediction-model data. 14 entity types, 79 fields. Helper:
  `seed_charms()` in [`backend/app/seed.py`](../../backend/app/seed.py).
  Split into study-level fields (entered once per article) and per-model
  fields (entered once per evaluated model) since 2026-05-17.
- **CHARMS + Multimodal** — global extraction template for machine-learning
  prediction models that use more than one kind of data. 14 entity types, 66
  fields. Helper: `seed_charms_mm()`.
- **PROBAST** — global quality-assessment template
  (`kind=quality_assessment`). 5 domains (Participants, Predictors, Outcome,
  Analysis, Overall), 29 fields: 20 signaling questions plus the judgments. Deterministic UUID.
  Helper: `seed_probast()`.
- **QUADAS-2** — global quality-assessment template for diagnostic-accuracy
  studies. 4 domains + Overall, 20 fields: 11 signaling questions with
  `allowed_values=['Y','N','Unclear']` plus the judgments. Deterministic UUID. Helper:
  `seed_quadas2()`.
- **PROBAST+AI 2.2.0** — instrument-exact global quality-assessment template
  (Moons et al., BMJ 2025) covering regression- and AI/ML-based prediction
  models. 13 sections / 95 fields in the form's page order (describes →
  signaling questions → judgment → rationale → applicability), including
  `assessment_scope` and the four Step-4 summary boxes; 20 assessor-owned
  fields carry no `llm_description`. Seeded under its own UUID
  (`00ba…0002`) — databases seeded before v2 keep their untouched v1 row
  (`00ba…0001`, 10×58) beside it. Helper: `seed_probast_ai()` in
  [`backend/app/seed_probast_ai.py`](../../backend/app/seed_probast_ai.py)
  (its own module because `seed.py` is at the file-size ratchet cap; the
  question banks live in `seed_probast_ai_data.py`).
  The four **overall** judgments are deliberately NOT fields: they are computed
  from the stored domain judgments by the worst-domain rule, configured by the
  `derived_judgments` spec on the template's `schema` JSONB (the domain
  judgments themselves get `signaling_worst` derived *defaults*).

> **Re-seeding updates PROBAST+AI, and only PROBAST+AI.** `seed_probast_ai`
> converges: it UPDATEs the existing row and replaces its sections and fields
> under deterministic ids on every run, unconditionally — no version compare,
> because gating on a `version` bump would reintroduce the forgotten-bump
> silent no-op it exists to fix. `version` is display metadata. The template
> ROW is never deleted (that would `SET NULL` every clone's
> `global_template_id`), and project clones are untouched.
>
> Every other `seed_*` helper is still idempotent *by primary key*: it returns
> early when the row already exists and never issues an UPDATE. A corrected
> definition there (new field, fixed `derived_judgments` coordinate) still
> needs `make db-fresh` locally, or a deliberate manual UPDATE in a deployed
> environment — `make db-seed` alone will silently keep the old row. They adopt
> convergence when their own instrument migrations touch them.
>
> **The project clone is a second copy with the same problem.** `schema` is
> written once, in the create branch of `template_versioning.clone_template()`; the
> idempotent re-import branch heals entity types and versions but never
> re-copies it, and nothing else assigns that column. So a corrected
> `derived_judgments` spec has to reach *both* `extraction_templates_global`
> and every `project_extraction_templates` row cloned from it. The run view
> reads the spec live off the project row, so a stale clone is what the
> reviewer actually sees.
>
> Quality-assessment templates are seeded as `kind=quality_assessment` in
> `extraction_templates_global`. When the frontend opens an assessment via
> `POST /api/v1/hitl/sessions` with `kind=quality_assessment`, the backend
> clones the template into `project_extraction_templates` (idempotent).
> See [`docs/reference/extraction-hitl-architecture.md`](../reference/extraction-hitl-architecture.md)
> for the full flow.

## Local development

### Automatic (recommended)

```bash
make db-fresh    # Reset + migrate + seed in one shot (`make reset-db` only resets)
```

### Manual

```bash
make db-seed                                                    # via the Makefile
# or
cd backend && uv run python -m app.seed                         # directly
```

## Production (Supabase)

### Default — the deploy converges the seed (adopted since #715)

The `prumo-web` service's Dockerfile `CMD` runs the seed on every boot,
between the privilege apply step and gunicorn:

```dockerfile
CMD ["sh", "-c", "python -m app.migrate && python -m app.infrastructure.privileges apply && python -m app.seed && gunicorn --logger-class app.utils.gunicorn_logger.JsonLogger -k uvicorn.workers.UvicornWorker -w 1 -t 120 -b 0.0.0.0:${PORT:-8000} app.main:app"]
```

Because `seed.py` is idempotent, every deploy converges the global template
catalogue with no manual step — a template merged to `main` is installed by
that same deploy. A seed failure aborts the boot: the container exits before
gunicorn binds, and the deploy fails loudly (`docs/reference/deployment.md`
§ Migrations). The `prumo-worker` service overrides the `CMD` (Celery) and runs
neither Alembic nor the seed.

### Escape hatch — one-off manual run

Only needed to seed prod *ahead* of a promotion (or against a paused deploy):

```bash
# Use the Supabase connection string (Settings → Database → Connection String → URI)
export DATABASE_URL="postgresql://postgres:PASSWORD@db.PROJECT.supabase.co:5432/postgres"

cd backend && uv run python -m app.seed

# Verify
psql "$DATABASE_URL" -c "SELECT name, version, kind FROM extraction_templates_global ORDER BY kind, name;"
```

## Re-seeding

The script is **idempotent**, in two shapes. PROBAST+AI converges — the row is
updated in place and its children replaced under the same deterministic ids, so
running it twice leaves an identical database. Every other template is left
alone if it already exists, and created otherwise.

## Verification queries

```sql
-- CHARMS
SELECT name,
       framework,
       version,
       (SELECT COUNT(*) FROM extraction_entity_types
        WHERE template_id = extraction_templates_global.id)  AS entity_types,
       (SELECT COUNT(*) FROM extraction_fields ef
        JOIN extraction_entity_types et ON ef.entity_type_id = et.id
        WHERE et.template_id = extraction_templates_global.id) AS fields
FROM extraction_templates_global
WHERE kind = 'extraction';

-- PROBAST + PROBAST+AI + QUADAS-2
SELECT name, kind, version,
       (SELECT COUNT(*) FROM extraction_entity_types et
        WHERE et.template_id = extraction_templates_global.id) AS entity_types,
       (SELECT COUNT(*) FROM extraction_fields ef
        JOIN extraction_entity_types et ON ef.entity_type_id = et.id
        WHERE et.template_id = extraction_templates_global.id) AS fields
FROM extraction_templates_global
WHERE kind = 'quality_assessment'
ORDER BY name;
```

Expected:

| Template | Version | Entity types | Fields |
| --- | --- | --- | --- |
| CHARMS | 1.1.0 | 14 | 79 |
| CHARMS + Multimodal (ML prediction) | 1.0.0 | 14 | 66 |
| PROBAST | 1.0.0 | 5 | 29 |
| PROBAST+AI | 2.2.0 | 13 | 95 |
| QUADAS-2 | 1.0.0 | 5 | 20 |

A database seeded before v2 carried a legacy `PROBAST+AI 1.0.0 | 10 | 58` row
alongside it — #693 moved the catalogue to a new primary key and left the old
one behind, and the seed never removes a row. Migration
`0063_drop_probast_ai_v1` deletes it, so the table above is now the whole
quality-assessment catalogue. The migration is a no-op on a database seeded
after #693, and skips itself (rather than aborting the deploy) if any recorded
instance still points at that row's catalogue sections.

Note `PROBAST 1.0.0` is NOT an older version of PROBAST+AI: it is classic
PROBAST (Wolff et al. 2019), a different instrument, and the template the E2E
QA suite is pinned to. It stays.

## Troubleshooting

### `column ... does not exist`

Supabase migrations ran but Alembic did not. Fix:

```bash
cd backend && uv run alembic upgrade head && uv run python -m app.seed
```

### `DATABASE_URL pointing to wrong database`

A shell-level `DATABASE_URL` is overriding `.env`. Either `unset DATABASE_URL`
or override explicitly:

```bash
cd backend && DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" uv run python -m app.seed
```

### "Seed appears to do nothing"

Idempotency. Verify rows exist:

```bash
psql "$DATABASE_URL" -c "SELECT name FROM extraction_templates_global;"
```

## References

- Seed script: [`backend/app/seed.py`](../../backend/app/seed.py)
- Makefile target: `db-seed` (`db-fresh` for reset + migrate + seed)
- PROBAST source: <https://www.probast.org/>
- CHARMS source: <https://bmcmedresmethodol.biomedcentral.com/articles/10.1186/s12874-023-01849-0>
- TRIPOD+AI: <https://www.tripod-statement.org/>
