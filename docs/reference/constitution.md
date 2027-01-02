---
status: stable
last_reviewed: 2027-01-02
owner: '@raphaelfh'
---

<!--
  Relocated from .specify/memory/constitution.md on 2026-06-10 when the
  spec-kit scaffolding was retired (the project consolidated on the
  superpowers planning format on 2026-05-24).
-->

# Prumo Constitution

## Core Principles

### I. Layered Architecture (NON-NEGOTIABLE)

The backend MUST follow a strict four-layer dependency flow:

```text
API (Endpoints) → Service → Repository → Model
```

- Endpoints MUST NOT access the database directly (no `db.execute()` in endpoints).
- Services MUST NOT import endpoint modules or return HTTP objects (`Request`, `Response`, `JSONResponse`). Services receive and return Python domain objects only.
- Repositories MUST NOT contain business logic. They perform CRUD and query operations exclusively.
- Repositories MUST call `flush()`, never `commit()`. Commit responsibility belongs to whoever owns the request's session — normally the service or endpoint.
- Every new feature MUST respect this flow: define models, create repositories, build services, expose via endpoints.

**Rationale**: Strict layering enforces testability in isolation, prevents circular dependencies, and keeps HTTP concerns out of business logic.

### II. Dependency Injection First

All runtime dependencies MUST be injected, never imported as global singletons.

- Backend: FastAPI `Depends()` for `DbSession`, `CurrentUser`, `SupabaseClient`.
- Services receive `db`, `user_id`, `storage`, and `trace_id` via constructor parameters.
- Repositories are instantiated inside the service that owns them.
- Factory functions (`app/core/factories.py`) MUST be used for complex dependency construction (e.g., `create_storage_adapter`).

**Rationale**: Constructor injection makes dependencies explicit, enables test doubles, and prevents hidden coupling.

### III. Split Migration Ownership (NON-NEGOTIABLE)

The `public` application schema is managed exclusively by **Alembic**. Supabase-owned schemas (`auth.*`, `storage.*`)
are managed exclusively by **Supabase CLI**. These domains MUST NOT cross.

**Alembic owns (`public` schema)**:

- All application tables, views, functions, triggers, indexes, and RLS policies in the `public` schema.
- Migration files live in `backend/alembic/versions/` (Python, named `{NNNN}_{slug}.py`).
- Apply with: `cd backend && uv run alembic upgrade head`.
- Generate new migration with: `make db-generate MSG="description"`.

**Supabase CLI owns**:

- Storage buckets, their limits, and the access policies that need nothing but the bucket itself (`supabase/migrations/`, for example `20260530221846_feedback_media_bucket.sql`).
- The `auth.users` trigger that auto-creates `profiles` (`supabase/migrations/0002_handle_new_user_trigger.sql`).
- **Do NOT add new application-table migrations to `supabase/migrations/`.**

**Alembic autogenerate safeguards**:

- `env.py` `include_object` filter excludes all non-`public` schemas and Supabase-injected tables.
- Alembic migration files MUST NOT reference `auth.*` or `storage.*` objects. The exception is an access policy on `storage.objects` that reads application tables: it lives in Alembic (for example `0003_storage_object_policies.py`).
- A CI script (`scripts/validate_migration_boundaries.sh`) enforces this automatically.

**Remaining rules (unchanged)**:

- Every new table MUST have Row Level Security (RLS) enabled in its Alembic migration.
- RLS policies MUST use `auth.uid()` and project-scoped helpers (`is_project_member()`, `is_project_manager()`).
- New PostgreSQL ENUM types MUST be created in the Alembic migration SQL AND registered in `POSTGRESQL_ENUM_VALUES` in
  `app/models/base.py`.
- Model columns using enums MUST use `PostgreSQLEnumType("enum_name")`, never raw Python `Enum`.

**Startup safety**:

- The application MUST refuse to start if `alembic current` ≠ `alembic head`. `check_pending_migrations()` in
  `app/main.py` enforces this.

**Rationale**: Splitting ownership prevents schema drift — Alembic autogenerate detects application-table changes while
Supabase CLI retains control over its internal auth/storage objects. RLS enforcement guarantees tenant isolation at the
database level.

### IV. Security by Design

Security controls are mandatory, not optional additions.

- Authentication: JWT validation via Supabase Auth (RS256/JWKS in production, HS256 in local development). `/mcp` alone also accepts personal access tokens (ADR 0020); their `user_id` comes from the verified token row, never from request input. `/mcp`, and only `/mcp`, also accepts prumo-issued OAuth access tokens (ADR 0022); REST, PostgREST and Storage never accept them.
- `user_id` MUST always be extracted from `user.sub` (JWT payload). It MUST NEVER be accepted from request bodies, query parameters, or path parameters.
- Sensitive data (API keys, tokens) MUST be encrypted at rest using per-user or per-row derived keys (`PBKDF2-HMAC-SHA256` with `ENCRYPTION_KEY` env var). Credentials that are only verified, never recovered (personal access tokens, OAuth authorization codes, access and refresh tokens), are stored as a SHA-256 hash instead (ADR 0020, ADR 0022).
- Every endpoint MUST apply rate limiting via `@limiter.limit("N/minute")`. The `/mcp` ASGI route and the OAuth routes apply the same limiter through its non-decorator API (ADR 0020, ADR 0022).
- CORS origins MUST be explicitly listed; wildcard origins (`*`) are forbidden in production. Exception (ADR 0022): five credential-less OAuth endpoints (protected-resource metadata, authorization-server metadata, token, register, revoke) answer `Access-Control-Allow-Origin: *` without credentials.
- Exposed response headers are limited to `X-Trace-Id`, `X-Response-Time` and `Content-Disposition`.

**Rationale**: Defense-in-depth at every layer — authentication, authorization (RLS), encryption, and rate limiting — prevents classes of vulnerabilities rather than individual bugs.

### V. Typed Everything

Static typing is mandatory across the entire stack.

- **Backend**: Python 3.11+ type hints on ALL public functions and method signatures. `mypy` runs in CI as a ratchet: an error whose file and code are not in `backend/.mypy_baseline` fails, and the baseline only shrinks. Pydantic schemas MUST be used for ALL API input/output validation.
- **Frontend**: TypeScript strict mode. `Zod` for runtime form validation. `@typescript-eslint` rules enforced. `any` types produce warnings and MUST be justified.
- Schemas MUST support both `snake_case` (Python) and `camelCase` (frontend) via `populate_by_name=True` and field aliases.

**Rationale**: Static types catch errors at compile time, serve as living documentation, and enable safe refactoring across a multi-layer codebase.

### VI. Frontend Conventions

The frontend MUST follow a consistent state and data-fetching strategy.

- **API Client**: `apiClient` from `frontend/integrations/api/client.ts` is the canonical HTTP client for all FastAPI
  calls. New code MUST NOT create ad-hoc `fetch()` wrappers.
- **Server State**: TanStack Query (v5) with structured `queryKey` factories for all FastAPI-backed data. Direct Supabase client usage is restricted to auth and storage (ADR 0007, 2026-06-07): all application data flows through the API client — the former "simple table operations" allowance is the documented root cause of the dual-read-path incident class and is revoked.
- **Client State**: Zustand stores for complex cross-component UI state. React Context for app-wide singletons (`AuthContext`, `ProjectContext`, `SidebarContext`).
- **Components**: Functional components with hooks only. shadcn/ui (Radix) for UI primitives. Domain components
  organized by category under `frontend/components/{domain}/`.
- **Forms**: `react-hook-form` + `Zod` for all form handling and validation.

**Rationale**: A single API client prevents inconsistent error handling. TanStack Query provides caching, deduplication, and background refetching. Zustand avoids prop drilling without Context boilerplate overhead.

### VII. Async All The Way

All I/O-bound operations MUST be asynchronous.

- ALL database operations use `async/await` with SQLAlchemy 2.0 async sessions.
- Long-running tasks (AI assessment, PDF processing, Zotero imports) MUST be offloaded to Celery workers via Redis broker.
- Decoupled operations go through Celery, not an in-process event bus.
- Endpoints MUST NOT perform blocking I/O on the main event loop.

**Rationale**: Async I/O maximizes throughput under concurrent load. Celery offloading prevents request timeouts for AI and file processing operations.

### VIII. Standardized API Contract

All API responses MUST use a uniform envelope format.

- Success: `ApiResponse(ok=True, data=..., trace_id=...)`.
- Failure: `ApiResponse(ok=False, error=ErrorDetail(code=..., message=...), trace_id=...)`.
- All custom exceptions MUST inherit from `AppError` and map to specific HTTP status codes (400, 404, 422, 401, 403, 409, 429, 502, 500).
- Global exception handlers (`register_exception_handlers`) catch `AppError`, `HTTPException`, and unhandled `Exception` uniformly.
- Every endpoint MUST generate and propagate a `trace_id` (UUID) for request tracing.
- Middleware stack order: `RequestIdMiddleware` → `LoggingMiddleware` → `TimingMiddleware`.
- Exception: the `/mcp` route speaks the MCP protocol (JSON-RPC results with `isError`), not the `ApiResponse` envelope (ADR 0020).
- Exception: the OAuth endpoints (metadata, authorize, token, register, revoke) speak RFC 6749/7591/8414/9728 JSON, not the envelope (ADR 0022).

**Rationale**: A uniform response envelope simplifies frontend error handling, enables centralized logging, and makes API behavior predictable for consumers.

### IX. Transparency & Traceability of AI-Assisted Decisions

Every AI-assisted value MUST be explainable and every human choice MUST be auditable.

- Each AI suggestion records **how it was generated** — an immutable per-call generation snapshot on the proposal (`extraction_proposal_records.generation_snapshot`: provider/model, extraction strategy + the prompt actually sent, sampling params, token usage), surfaced to the reviewer. Runner identity comes from the owning extraction attempt (`extraction_attempts.owner_id`) and is revealed only under the per-run reveal rule; proposals that predate attempts name no runner.
- A **domain "no information" / disposition answer** — that the source does not state the item, or the item is not applicable / not evaluated — is a first-class recorded proposal carrying a coded `absent_reason` (`{"value": null, "absent_reason": <code>}`) with its rationale ([ADR-0016](../adr/0016-typed-absent-reason-marker.md)). A reviewer accepts it like any AI version; it counts as a **resolved** value.
- A **genuine unresolved state** — no proposal, an unaccepted proposal, or a rejected decision — carries no disposition and is **not** a silent drop: the proposal trail records that the run examined the field.
- Every human selection of an AI version is **append-only**: the `ExtractionReviewerDecision` trail records who chose which `proposal_record_id` and when; switching versions never rewrites history.
- Surfacing provenance is **data-driven and forward-compatible**: new provenance fields render without a UI change, so adding traceability never requires a schema or component migration first.
- **Screening**: an AI may take part in a screening outcome only in a role the team chose and stored; its result is never shown as a person's answer; it is hidden until the person answers unless the team chose otherwise, and then every such answer is marked; it is always reversible and counted apart in every report. ([ADR-0032](../adr/0032-ai-takes-part-in-screening.md))

**Rationale**: AI-assisted extraction is only trustworthy when a reviewer can see what produced a value and an auditor can reconstruct every human decision. Provenance-by-default and append-only selection make the system's reasoning legible and its review trail tamper-evident.

### X. Code That Stays Easy to Change (NON-NEGOTIABLE)

Every change MUST leave the code at least as easy to read, test and change as it found it.

- **No dead code.** Code, copy, documentation, database objects and dependencies that nothing uses are deleted, never commented out or kept in case. A replacement removes what it replaces in the same PR. What must outlive one release, so that the old page and the new API can meet, says so in a comment and goes in the next one. CI: `knip` in two modes, `vulture`, `check_copy_keys.py`.
- **No failing test, and no silent one.** `dev` and `main` stay green. A red check is fixed at its cause: no test is skipped, loosened, rerun until it passes or deleted to turn it green. Playwright's one retry in CI reports a flaky test, it does not excuse it. In CI the backend suite skips nothing.
- **A test proves something.** A fix starts with a test that failed without it. A rule the database holds is tested against the real database. A test fails when its rule is broken. It waits for a state, not for an amount of time; a fixed wait only proves that nothing happens.
- **One rule, one implementation.** A rule that two places need is a function both call, never a copy. CI holds this for ownership predicates (`check_scope_guards.py`).
- **The least code that solves the problem.** No option, layer or abstraction without a present use, and the structural fix before the patch. Files stay small (`check_file_size.py`).
- **Exceptions only shrink.** The baseline of a CI gate is a debt list: a PR that clears an entry removes its line. A new line is accepted only for something the tool cannot see, with the reason in the same PR.
- **Documentation says what is true now.** It changes in the PR that changes the code. Shipped plans move to the archive, and history stays in `git log` and the ADRs.

**Rationale**: Code is read and changed far more often than it is written. Dead code is read as live, a test that is ignored hides the next failure, and a rule with two copies drifts apart. Gates in CI keep this true without anybody having to remember it.

## Technology & Tooling Constraints

The following technology choices are binding for all contributors:

| Concern                  | Tool                                             | Notes                                                                                   |
|--------------------------|--------------------------------------------------|-----------------------------------------------------------------------------------------|
| Python package manager   | `uv`                                             | Never use `pip install` directly                                                        |
| Frontend package manager | `npm`                                            |                                                                                         |
| Python linter/formatter  | Ruff                                             | 100-char line length, Python 3.11+ target                                               |
| Python type checker      | mypy                                             | Ratchet in CI (`backend/.mypy_baseline` only shrinks); `warn_return_any = true`         |
| Frontend linter          | ESLint                                           | typescript-eslint + react-hooks plugins                                                 |
| Backend test framework   | pytest                                           | Ratcheted gates: 62% global / 80% diff / 85% critical-path (see ci.yml; never lowered)  |
| Frontend test framework  | Vitest                                           | @testing-library/react + MSW for mocking                                                |
| Dead code                | knip + vulture                                   | knip at zero in two modes; `backend/.vulture_baseline` only shrinks                     |
| Structured logging       | structlog                                        | All backend logging via `LoggerMixin` or `get_logger()`                                 |
| Rate limiting            | slowapi                                          | Keyed by a hash of the bearer token, else the address (`app/utils/rate_limiter.py`)     |
| Database migrations      | Alembic (public schema) + Supabase CLI (storage) | `make db-generate MSG=...` for app tables; Supabase CLI for storage bucket changes only |
| Background tasks         | Celery + Redis                                   | Task definitions in `app/worker/tasks/`                                                 |
| AI models                | Several providers via Pydantic AI v1 (<2)        | Roster in `backend/app/llm/models/`; BYOK supported; `backend/app/llm/` is the single call-layer doorway; Logfire (OTel) for LLM observability |

## Development Workflow & Quality Gates

### Branching Strategy

- `main` — Production (protected, requires PR review).
- `dev` — Development integration branch.
- `feature/*` — Feature branches (branch from `dev`).
- `fix/*` — Bug fix branches (branch from `dev`).

### Commit Convention

All commits MUST use conventional commit prefixes:
`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`.

### CI Pipeline (GitHub Actions)

Every push/PR to `main` or `dev` MUST pass the full CI gate defined in
[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) — that workflow is
the authoritative, complete list of jobs (backend lint/tests/E2E/build,
**architectural fitness**, diff- and critical-path coverage, frontend
lint/tests/E2E/build, and the API-contract drift gate). Coverage gates are
ratcheted at **62% global / 80% diff / 85% critical-path** (see ci.yml; never
lowered). No merge is permitted when any required gate fails.

### File Location Conventions

| Artifact                 | Path                                                                         |
|--------------------------|------------------------------------------------------------------------------|
| FastAPI endpoint         | `backend/app/api/v1/endpoints/{domain}.py` + register in `router.py`         |
| Service                  | `backend/app/services/{domain}_service.py`                                   |
| Repository               | `backend/app/repositories/{entity}_repository.py` (constructed directly by the service that owns it)                        |
| SQLAlchemy model         | `backend/app/models/{entity}.py` + export in `__init__.py`                   |
| Pydantic schema          | `backend/app/schemas/{domain}.py`                                            |
| App table migration      | `backend/alembic/versions/{NNNN}_{slug}.py` (Alembic)                        |
| Storage migration        | `supabase/migrations/{NNNN}_{description}.sql` (Supabase CLI only)           |
| React component          | `frontend/components/{category}/{ComponentName}.tsx`                         |
| React page               | `frontend/pages/{PageName}.tsx`                                              |
| Frontend API service     | `frontend/services/{domain}Service.ts`                                       |
| React hook               | `frontend/hooks/{domain}/use{Name}.ts`                                       |
| Backend unit test        | `backend/tests/unit/test_{module}.py`                                        |
| Backend integration test | `backend/tests/integration/test_{module}.py`                                 |

## Governance

This constitution is the authoritative reference for all architectural and process decisions in Prumo. It supersedes informal conventions and ad-hoc patterns found elsewhere in the codebase.

### Amendment Procedure

1. Propose the change with rationale in a PR modifying this file.
2. The change MUST be reviewed and approved by at least one maintainer.
3. If the amendment modifies a NON-NEGOTIABLE principle, a migration plan MUST accompany the PR describing how existing code will be brought into compliance.
4. Version MUST be incremented per semantic versioning:
   - **MAJOR**: Removal or redefinition of a core principle.
   - **MINOR**: Addition of a new principle or material expansion of an existing one.
   - **PATCH**: Clarifications, wording fixes, non-semantic refinements.

### Compliance

- All PRs and code reviews MUST verify adherence to these principles.
- Added complexity beyond what a principle prescribes MUST be justified in the PR description.
- Use `AGENTS.md` as the runtime development guidance companion to this constitution.

**Version**: 2.6.0 | **Ratified**: 2026-02-16 | **Last Amended**: 2027-01-02

> 2.6.0: §X, new: no dead code, no failing or silent test, one implementation
> per rule, exceptions that only shrink, documentation that is true now. A new
> principle, so it is a MINOR. The leftovers of earlier releases and the
> backend tests that CI skipped went in the same PR; what stays open is in
> [`docs/ROADMAP.md`](../ROADMAP.md) § Engineering.
>
> 2.5.1: facts that had drifted from the code: migration file names, the mypy
> ratchet, the exposed headers, the rate-limit key, the AI providers, the
> injected dependencies, and which side owns an access policy on stored files.
> No rule changes, so it is a PATCH.
>
> 2.5.0: §IX gains the screening clause (ADR-0032): the role an AI may have
> in a screening outcome, when its result is hidden, and how it is reported.
> A new rule beside the ones there were, so it is a MINOR.
>
> 2.4.0: §IV and §VIII materially expanded for OAuth on `/mcp` (ADR 0022) —
> prumo-issued OAuth access tokens accepted only on that route, codes and
> tokens hashed at rest, the OAuth routes rate-limited through the
> non-decorator API, five credential-less endpoints exempt from the explicit
> CORS list, and an RFC-JSON exception to the `ApiResponse` envelope for the
> OAuth routes. Neither §IV nor §VIII is NON-NEGOTIABLE, so no migration plan
> accompanies this MINOR bump.
>
> 2.3.0: §IV and §VIII materially expanded for personal-access-token
> authentication on `/mcp` (ADR 0020) — a second bearer credential accepted
> only on that route, hashed (not encrypted) at rest because it is only ever
> verified, never recovered, and an MCP-protocol exception to the
> `ApiResponse` envelope for that same route. Neither §IV nor §VIII is
> NON-NEGOTIABLE, so no migration plan accompanies this MINOR bump.
>
> 2.2.2: §IX mechanism bullet re-pointed from the run-level
> `extraction_runs.results['provenance']` snapshot to the per-call
> `extraction_proposal_records.generation_snapshot`. The generation facts
> (provider/model, strategy, prompt sent, sampling params, token usage) are
> unchanged. Runner identity comes from the owning attempt's `owner_id` behind
> the per-run reveal, so proposals written before attempts name no runner.
> This corrects a stale description of the mechanism, so it is a PATCH.
>
> 2.2.1: §IV encryption bullet widened from "per-user derived keys" to
> "per-user or per-row derived keys" — project-shared endpoint secrets
> (`project_llm_endpoints`) derive per row (`endpoint:{id}`, domain-separated
> from the per-user namespace) because they are shared by a project, not
> owned by a user. Same primitive, same env var; a wording clarification.
>
> 2.2.0: §IX abstention bullet split into the two concepts it conflated
> (ADR-0016) — a coded-`absent_reason` disposition answer is a first-class
> **resolved** proposal (`{"value": null, "absent_reason": <code>}`), distinct
> from a genuine unresolved state (bare null / unaccepted / rejected), which
> carries no disposition. Replaces the bare `{"value": null}` abstention pin.
>
> 2.1.1: the CI-Pipeline section was re-pointed to ci.yml — it had drifted to
> a stale 5-job list with `--cov-fail-under=70` while the tooling table (and CI)
> already enforced 62. ci.yml is the source of truth for the enforced gate set.
>
> 2.1.0 amendments: §V/tooling-table aligned with the actual CI gates
> (mypy advisory-until-clean; coverage 62/80/85 ratchet replaces the
> aspirational 70%) — a "non-negotiable" doc that CI contradicts trains
> agents to discount every MUST in it; §VI direct-Supabase-read
> allowance revoked per ADR 0007 (single API read path); relocated
> from `.specify/memory/` when spec-kit was retired.
