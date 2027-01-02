---
status: stable
last_reviewed: 2027-01-02
owner: '@raphaelfh'
---

> **Status:** Stable · Owner: @raphaelfh

# Deployment

Why this topology: [ADR 0024](../adr/0024-coolify-vps-and-supabase-sa-east-1.md).

## Topology

```text
Browser
   │
   ▼
Vercel ─── (VITE_API_URL=https://prumo-api.healthnumbers.com.br) ──▶ Traefik (Coolify proxy, Let's Encrypt)
                                                              │
                                                              ▼
                                                          prumo-web (FastAPI + gunicorn)
                                                              │
                                                              │ Celery .delay()
                                                              ▼
                                                          prumo-redis (internal network)
                                                              ▲
                                                              │ broker
                                                              │
                                                          prumo-worker (Celery)
                                                              │
                                                              ▼
                                                          Supabase prumo-sa (Postgres + Auth + Storage)
                                                          (web also writes directly)
```

The backend runs on a Hostinger VPS in Campinas (Brazil) managed by
**Coolify**: project `prumo`, environment `production`, three resources.
Supabase is the managed project `prumo-sa` (ref `pwtaciozopymgcwimxxh`,
region `sa-east-1`, São Paulo). The frontend stays on Vercel at
`https://prumoai.vercel.app`.

## Services

| Service | Builder | Start | Public | Healthcheck | Limits |
| --- | --- | --- | --- | --- | --- |
| `prumo-web` | Coolify Dockerfile build of `backend/Dockerfile` (base directory `/backend`, branch `main`) | Dockerfile `CMD`: `python -m app.migrate && python -m app.infrastructure.privileges apply && python -m app.seed && gunicorn --logger-class app.utils.gunicorn_logger.JsonLogger -k UvicornWorker -w 1 -t 120 -b 0.0.0.0:${PORT:-8000}` | yes — `https://prumo-api.healthnumbers.com.br` (port 8000 behind Traefik) | Coolify HTTP probe on `GET /health` (see below) | 1 GB, 1.5 CPU |
| `prumo-worker` | same build, same image | `celery -A app.worker.celery_app worker --loglevel=info --queues=extractions,imports,exports,celery`, set with the Custom Docker Option `--entrypoint` (it replaces the Dockerfile `CMD`) | no | none (Celery serves no HTTP) | 2 GB, 2 CPU |
| `prumo-redis` | Coolify database `redis:8.2` | no persistence (broker only: `task_acks_late` + `task_reject_on_worker_lost` cover a restart) | no — internal network only | Coolify default | — |

The worker's `--queues` list above is the in-repo mirror of the Coolify
entrypoint: `backend/tests/unit/test_celery_routes_drift.py` reads it from
this file and fails when a routed queue is missing. Change both together.

**Health checks.** Coolify's HTTP probe runs inside the container, so the
image installs `curl` and `prumo-web` is probed on `GET /health` (port 8000): a
build whose container never answers is not rolled out. Set on 2026-12-26: `GET
http://localhost:8000/health`, expected 200, interval 5 s, timeout 5 s, retries
60, start period 5 s; a change there applies from the next deploy on. That gives a
new container about 5 minutes, and it needs them: the migrations (tried again for
up to 2 minutes when a lock is in the way), the privileges and the seed all run
before the first answer. A shorter window could give the container up after its
migrations committed, and leave the old code on the new database. The image carries no
`HEALTHCHECK` (it would mark every worker container unhealthy, since web and
worker share the image). The worker has no probe of its own: while it runs it
leaves a sign of life in Redis (`app/worker/queue_health.py`, kept 3 minutes),
which `/health` reports as `checks.worker_ready`. `false` means nothing consumes
the queue (the worker is down, or it [waits for the schema](#the-worker-waits-for-its-schema)),
and a protocol draft is refused at once. Still read `/health`
after every deploy (deploy-release skill § Verify prod).

**Client IP.** Traefik overwrites `X-Real-Ip` with the caller's address, so
`prumo-web` sets `TRUSTED_CLIENT_IP_HEADER=X-Real-Ip`. The DNS record for the
API is DNS-only in Cloudflare; turning on Cloudflare's proxy would make
Traefik see Cloudflare's address and needs `CF-Connecting-IP` instead.

## Worker — task runner

Every Celery task in `backend/app/worker/tasks/` delegates to a single
shared runner:

```python
from app.worker._runner import run_task

@celery_app.task
def my_task(self, ...):
    async def run():
        async with AsyncSessionLocal() as db:
            ...
    return run_task(run)
```

`run_task` calls `asyncio.run(coro_factory())` — a fresh loop per task.
**Do not** cache event loops in module globals (we tried; see the
2026-05-24 incident). **Do not** cache the Supabase client at module
scope; `get_supabase_client()` returns a new instance per call, so the
httpx connection pool stays bound to the current loop.

## Worker — unregistered upload sweep

The browser stores a PDF in the `articles` bucket and then registers it; if the
registration never happens the object stays, and the client cannot delete it
(the storage DELETE policy needs an `article_files` row). Both cleanups run on
the existing `celery` queue (no new queue, no scheduler), never inside a request,
and publish with `retry=False` so a broker outage cannot stall the request.

- **After a registration:** `sweep_unregistered_objects_task` lists only
  `{project}/{article}/` and removes an object when the article exists in that
  project, no `article_files` row anywhere holds that exact key (read after the
  listing), storage's `created_at` is over 24 h old (missing or unreadable keeps
  it), and the name has a shape the app generates (browser
  `<13 digits>-<base36>.<ext>`, server `<32 hex>.<ext>`). Human-named keys, such
  as legacy Zotero ones, are never touched.
- **After an article delete:** the request removes only the registered keys, then
  queues `cleanup_deleted_articles_task` in batches of 100 articles (100 x at most
  1.5 s = 150 s, inside the 240 s soft limit; 10,000 deleted articles = 100 tasks
  at 30/min). For each folder it removes the generated-name leftovers with no age
  rule, but only if the article row is really gone at that moment and no row
  anywhere still holds the key.

Errors are logged (`article_storage_sweep_failed`, `article_storage_cleanup_failed`)
and never reach the request; a removal logs `article_storage_sweep` or
`article_storage_cleanup` with counts and keys. A failed enqueue only skips that
cleanup.

## Observability — log lines

With `DEBUG=false` web and worker print one JSON object per line on stdout
(`app/utils/json_logs.py`), whoever wrote it: the app, uvicorn, gunicorn, Celery,
SQLAlchemy. With `DEBUG=true` the same lines are a readable console.
`configure_logging` (`app/core/logging.py`) sets this up in each web worker,
in the Celery parent and its children, and in `app.migrate`; gunicorn's master
does not load the app and has `--logger-class app.utils.gunicorn_logger.JsonLogger`.

- Always: `event`, `level`, `logger`, `timestamp` (UTC); `trace_id` in a
  request; then the fields of the event.
- `exception` is the traceback: no local values, at most 50 frames per error.
  Any text in a field is cut to 7,000 characters, start and end kept, because
  Docker cuts a line at 16 KB.
- The access lines of uvicorn and gunicorn are off: they hold the raw path and
  query. `request_started` and `request_completed` replace them.
- The arguments that Celery attaches to its records are never printed.
- The level is INFO; Celery's `--loglevel` is not read. In DEBUG the app's own
  lines go down to DEBUG, a library's do not.
- Not JSON: what `app.infrastructure.privileges` and `app.seed` print at boot,
  the traceback of a failed migration (stderr), Celery's `Warm shutdown`
  notice, and what Python itself writes to stderr.

## Observability — task-registry alerts

`LoggedTask.on_failure` emits two distinct structlog events:

| Event | Meaning | Recommended alert |
| --- | --- | --- |
| `task_failed` | Generic task crash (business error, retry exhausted). | Aggregate; alert above baseline rate. |
| `celery.task_unregistered` | The worker received a task name it has no handler for. **P1** — always caused by `celery_app.include` drift or a routing typo. | Page on first occurrence. |

The drift guard at `backend/tests/unit/test_celery_app_task_registry.py`
prevents this in CI, but the log event is the runtime safety net.

## Environment variables

The tracked templates are `backend/.env.example` and the root `.env.example`; real env files match `.gitignore` line 21 (`.env.*`). Two hosts, two requirement sets: the **Coolify (backend)** tables immediately below, and the **Vercel (frontend)** subsection further down (the `VITE_` prefix rule makes them genuinely different). These tables are the canonical reference; the running Coolify env is the source of truth for values.

**Where values live in Coolify.** A value both services need is an
environment-level **Shared Variable** (Project `prumo` → `production` →
Shared Variables), and each application references it as
`{{environment.KEY}}`, so web and worker cannot drift. A value only one
service needs is set on that application. A changed value reaches a container
on that application's next redeploy. `SUPABASE_URL` is currently a literal on
each application rather than a reference: the shared variable was malformed
during the cutover.

### Shared across all services

| Key | Source |
| --- | --- |
| `ENCRYPTION_KEY` | set once, never rotate (encrypted Zotero and LLM-connection keys would become unreadable); MUST be the same value across web + worker (Zotero credentials are cross-process). Both refuse to boot while it is blank or the `.env.example` placeholder, unless `SUPABASE_ENV=local` (`app/core/security.py::check_encryption_key`) |
| `SUPABASE_URL` | Supabase project settings (`https://pwtaciozopymgcwimxxh.supabase.co`) |
| `SUPABASE_ANON_KEY` | Supabase project settings |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase project settings |
| `DATABASE_URL` | Supabase Session pooler (used for app traffic; see [Reaching prod Postgres](#reaching-prod-postgres)) |
| `DIRECT_DATABASE_URL` | Supabase direct (used by Alembic at boot) |
| `REDIS_URL` | `redis://prumo-redis:6379/0` style URL on the Coolify internal network (copy the internal URL from the `prumo-redis` resource) |
| `OPENAI_API_KEY` | OpenAI dashboard |
| `ANTHROPIC_API_KEY` | Optional. Anthropic Console. **Setting it opens extraction and screening on Claude to every member, without a limit**: it is the last rung of their key ladder, like `OPENAI_API_KEY` for OpenAI. Protocol drafts never use it |
| `PROTOCOL_DRAFT_ANTHROPIC_API_KEY` | Optional. A second Anthropic key, for protocol drafts only and always under `PROTOCOL_DRAFT_DAILY_LIMIT`; nothing else reads it (ADR 0028). Set the same key on web AND worker: web decides whether a person without an AI key may start a draft, the worker runs it. Unset on web, those people are asked for a key; unset on the worker only, their drafts fail and give their use back. Create it in a workspace of its own and set a spending limit there |
| `PROTOCOL_DRAFT_MODEL` | Optional. The Claude model of drafts by people with no key for their own engine. Default `claude-sonnet-5-6`; it must be in [`anthropic.yaml`](../../backend/app/llm/models/anthropic.yaml), or web and worker refuse to boot. The pasted protocol text goes to Anthropic. The default model does not require 30-day data retention; some others do. What Anthropic keeps is on [its retention page](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) |
| `PROTOCOL_DRAFT_EFFORT` | Optional. How hard Claude works on a draft: `low`, `medium`, `high`, `xhigh` or `max`. Default `low`; any other value stops web and worker from booting. It holds for every draft on a Claude model that takes an effort, and for the question a draft may ask first, also on a person's own key, and for nothing else: extraction stays at `medium`, and the AI match in screening is always asked at `low`. A higher one spends more tokens and may not finish in the 240 seconds and 20,000 tokens a draft has. Set the same value on web and worker |
| `PROTOCOL_DRAFT_DAILY_LIMIT` | Optional. How many drafts on `PROTOCOL_DRAFT_ANTHROPIC_API_KEY` one person may start in any 24 hours, over all their projects. Default `10`; `0` never uses that key for drafts. It counts drafts: one that ends in questions to choose from gives its use back. It does not count suggestions ("Try another question"): each takes one of the question uses below; a redraw is a draft. The question asked before a draft has a fixed limit of its own, 20 in any 24 hours, which is not a setting; `0` here stops those questions, suggestions included, on that key (ADR 0028). Set the same value on web and worker. **For the four `PROTOCOL_DRAFT_*` settings**: an empty value means unset, so the default (no key, for the key), and spaces around a value do not count. A wrong value stops the boot of web and worker, a shared-variable reference that Coolify did not resolve (`{{environment.X}}`) included; the log names the setting and never its value |
| `LLM_DEFAULT_MODEL` | Leave unset in production: the code default (`gpt-5.6-luna`, with `LLM_PROVIDER=openai`, in `app/core/config.py`) then ships with the deploy. The pair is the FALLBACK for projects with no stored `llm_engine` setting (the ⚙ popover writes `projects.settings.llm_engine`, which wins). If you do set it, set the same value on web and worker: web checks the engine before it queues work and the worker runs it |
| `DEBUG` | `false` |
| `RATE_LIMIT_PER_MINUTE` | `60` |
| `PROJECT_NAME` | `Prumo API` |
| `API_V1_PREFIX` | `/api/v1` |
| `SUPABASE_ENV` | `production` |

`/health.commit` reads `SOURCE_COMMIT`, which Coolify passes to the build
when **Include Source Commit in Build** is on for `prumo-web`; the Dockerfile
copies it into the image env. With it off, `/health.commit` is `unknown`.

### Reaching prod Postgres

Connect only through the Session pooler:
`postgresql://postgres.pwtaciozopymgcwimxxh:<password>@<pooler-host>:5432/postgres?sslmode=require`,
where `<pooler-host>` is the `sa-east-1` pooler host shown under **Connect** in
the Supabase dashboard. The direct host `db.<project-ref>.supabase.co` is
IPv6-only and refuses IPv4 clients. The password is the one in the
`DATABASE_URL` shared variable; pass it inline (`DATABASE_URL=... uv run ...`),
never by editing `backend/.env`. Never use Supabase's "Reset database
password": `prumo-web` and `prumo-worker` both hold the current one.

### Service-level overrides

| Service | Key | Value |
| --- | --- | --- |
| `prumo-web` | `CORS_ORIGINS` | Comma-separated allow-list that **extends** the always-allowed defaults baked into [`backend/app/core/config.py`](../../backend/app/core/config.py) (already pins `prumoai.vercel.app` + localhost). The running Coolify env is the source of truth, not this table. |
| `prumo-web` | `PUBLIC_APP_URL` | Public origin of the web app, used for links in agent results (`editor_url`) and the OAuth consent page. Default `https://prumoai.vercel.app`. There is no staging environment today; one would set its own origin here. |
| `prumo-web` | `PUBLIC_API_URL` | `https://prumo-api.healthnumbers.com.br`. Turns OAuth for `/mcp` on and is its issuer (ADR 0022): changing it makes every MCP OAuth client authorize again. |
| `prumo-web` | `MCP_ALLOWED_HOSTS` | Comma-separated `Host` allow-list for the `/mcp` mount (`prumo-api.healthnumbers.com.br` in production). Default `localhost:*,127.0.0.1:*,[::1]:*,test`; a host not listed gets 421, so leaving it unset in production fails closed. |
| `prumo-web` | `MCP_ALLOWED_ORIGINS` | Comma-separated browser `Origin` allow-list for `/mcp`. Default empty: no browser origin may call it (CLI agents send no `Origin` and pass). |
| `prumo-web` | `MCP_MAX_INFLIGHT_PER_TOKEN` | Concurrent `/mcp` requests per token per process (default 4, half the default web pool of 8, so one token cannot hold every connection); over it the request gets 429 with `Retry-After: 1`. Keep it at most half of `DB_POOL_SIZE` + `DB_MAX_OVERFLOW`. |
| `prumo-web` | `DB_POOL_SIZE` | Web engine pool size (default 5; at least 1). Rule: web `DB_POOL_SIZE` + `DB_MAX_OVERFLOW` + the worker's connections stay at or below the pooler client cap. Production uses the Supabase pooler in session mode, capped at 15 clients: defaults give web 5 + 3 = 8, worker 2 children x up to 2 sessions = 4 (an assumption: no setting caps sessions per task), total 12, leaving 3 for migrations and admin sessions. Raising web or worker concurrency means re-doing this sum. |
| `prumo-web` | `DB_MAX_OVERFLOW` | Connections the web pool may open beyond `DB_POOL_SIZE` under load (default 3; 0 gives a fixed-size pool); counts toward the pooler cap above. |
| `prumo-web` | `DB_POOL_TIMEOUT` | Seconds a request waits for a pooled connection (default 10). Past it, or when the database refuses or drops the connection, `/mcp` answers 503 with `Retry-After: 2`, during the token lookup or the tool call alike. |
| `prumo-web` | `RATE_LIMIT_STORAGE_URI` | The `prumo-redis` internal URL. Unset falls back to `memory://`, which is per process: limits then reset on restart and are not shared across instances. |
| `prumo-web` | `TRUSTED_CLIENT_IP_HEADER` | `X-Real-Ip` in production. The request header every per-IP rate-limit key reads (OAuth `/register` and `/token`, unauthenticated `/mcp`, anonymous REST). Unset keys on the TCP peer, which behind Traefik is the proxy: every caller then shares one bucket. Trust assumption: Traefik overwrites a caller-supplied `X-Real-Ip`, and `prumo-web` publishes no port that bypasses Traefik. A value that is not one IP literal falls back to the peer. Never set it on a service reachable without the proxy. |
| `prumo-web` | `NCBI_EMAIL` | Required for Search and Sources (check a PubMed query, run it, try its import again) and for PMID imports; the process boots without it. Contact email sent to NCBI E-utilities with `tool=prumo` (NCBI asks for one). Use a shared address, never a person's: the screen promises that no personal e-mail is sent. Unset, those routes answer 503 `NCBI_EMAIL_NOT_CONFIGURED`; only a dry run of a PMID import needs none. Set it on `prumo-worker` too. |
| `prumo-worker` | `NCBI_EMAIL` | Required for the same features, with the same value as `prumo-web`: the worker's efetch calls send it with `tool=prumo`. Set only on `prumo-web`, a search is saved and answered 202, then its import fails in the worker with no cause shown, and *Try again* fails the same way (the worker log says `pubmed_import.aborted`). |

### Feedback / Linear

| Key | Purpose | Used by |
| --- | --- | --- |
| `LINEAR_API_KEY` | Linear personal/workspace API key (SECRET) — used to create feedback issues via the Linear GraphQL API | `worker` (only `feedback_tasks` reads them) |
| `LINEAR_TEAM_ID` | Linear **Feedback** team UUID (key `FEE`) — in-app feedback and problem reports sent by an AI tool route here; the Prumo team is GitHub-sync/automation only, NOT the feedback target. Must be the team **UUID, not the `FEE` slug** (`issueCreate(teamId:)` requires the UUID; the slug fails). Validated at boot in `config.py`; the live value lives in the Coolify shared variable (source of truth). | `worker` (only `feedback_tasks` reads them) |
| `FEEDBACK_MEDIA_BUCKET` | Supabase Storage bucket for feedback screenshots/clips (default `feedback-media`) | `worker` |

### Vercel (frontend) — only `VITE_*` reaches the browser

The frontend is a **Vite** SPA (not Next.js). Vite exposes **only** variables prefixed
with `VITE_` to the client bundle — `vite.config.ts` does not override the default
`envPrefix`. Every other variable (`SUPABASE_URL`, `NEXT_PUBLIC_*`, `POSTGRES_*`, …) is
absent from `import.meta.env` at build time and resolves to `undefined` in the browser.

Canonical frontend vars (set in the Vercel project for Production + Preview):

| Key | Required | Notes |
| --- | --- | --- |
| `VITE_API_URL` | yes | Backend base URL (`https://prumo-api.healthnumbers.com.br`). |
| `VITE_SUPABASE_URL` | yes | Supabase project URL — same value as the integration's `SUPABASE_URL`, but it must carry the `VITE_` prefix. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | yes | Supabase publishable (anon) key. `VITE_SUPABASE_ANON_KEY` is accepted as a fallback. |
| `VITE_SITE_URL` | yes | Auth redirect base for the sign-up-confirmation and password-reset e-mails (`getAuthRedirectBaseUrl` in `frontend/pages/Auth.tsx`; falls back to `window.location.origin` when unset). Must equal the production origin **and** be allow-listed in Supabase — see [Supabase auth redirects](#supabase-auth-redirects-the-silent-failure) below. |
| `VITE_SUPABASE_ENV` | optional | `local` points the client at the local Supabase URL; anything else (or unset) means `production`. |

A build without the Supabase URL or key shows a notice that names both, in place
of the app (`frontend/integrations/supabase/client.ts`).

#### The welcome page is static, in two languages

`frontend/welcome/plugin.ts` fills `page.html` from `copy.ts` at build time and
writes `/welcome/` (English) and `/welcome/pt/` (Portuguese), outside the app
bundle; Vite's dev server answers the same addresses. An inline script in
`index.html` sends a visitor there from `/` when the browser holds no Supabase
session and the address carries no sign-in answer: in the language they chose on
the page, else in the browser's. Every other address goes to the app.

The launch film is on YouTube: `film` in `copy.ts` holds the video id, per
language. The Portuguese page shows the English film until its own is uploaded.
The page shows its own poster and loads the player on click. YouTube cannot
replace a video, so a new cut means a new id.

#### The Supabase ↔ Vercel integration does not feed the Vite build

Installing the integration auto-syncs (and keeps fresh) these into the Vercel project:

```text
POSTGRES_URL, POSTGRES_PRISMA_URL, POSTGRES_URL_NON_POOLING, POSTGRES_USER,
POSTGRES_HOST, POSTGRES_PASSWORD, POSTGRES_DATABASE,
SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY), SUPABASE_JWT_SECRET,
NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

None of them carry the `VITE_` prefix, so the Vite build ignores all of them; the app
keeps reading the manually-set `VITE_SUPABASE_*` copies. The integration is handy as a
value source and for the Studio link, but it is **not** what makes the frontend work and
it does **not** replace the `VITE_*` vars. (`frontend/config/supabase-env.ts` resolves
only `VITE_SUPABASE_*` for exactly this reason — it deliberately does not read the
non-`VITE_` names, since they are invisible to the build.)

> **Key-rotation drift — the one thing to remember.** If you rotate the Supabase
> anon/publishable key, the integration refreshes `SUPABASE_PUBLISHABLE_KEY` /
> `NEXT_PUBLIC_*` automatically but **not** `VITE_SUPABASE_PUBLISHABLE_KEY`. Update the
> `VITE_` copy by hand, or production login breaks while the integration-managed vars
> still look current.
>
> **Security trap — never widen `envPrefix`.** Do not "activate" the integration vars by
> adding `SUPABASE_`, `POSTGRES_`, or `NEXT_PUBLIC_` to `envPrefix` in `vite.config.ts`.
> That would inline `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` /
> `SUPABASE_JWT_SECRET` / `POSTGRES_PASSWORD` into the public JS bundle — a credential
> leak (the secret / service-role key bypasses RLS). Keep `VITE_` as the only prefix and
> re-expose just the two public values (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`).

#### Backend secrets do not belong in the Vercel project

The Vercel project currently also holds backend-only vars (`SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_SECRET_KEY`, `DATABASE_URL`, `DIRECT_DATABASE_URL`, `ENCRYPTION_KEY`,
`OPENAI_API_KEY`, `REDIS_*`, `RAILWAY_RUN_COMMAND`, …). FastAPI runs on **Coolify**, not
Vercel, so these are unused by the static build (no `VITE_` prefix → never bundled) but
are needless secret surface on a second platform. They are safe to delete from Vercel;
keep them only in Coolify.

#### Confirm email stays on

An invitation to a project belongs to whoever is signed in with its address. Supabase Auth's
**Confirm email** setting is what proves that the address is theirs: with it off, anybody can sign
up with somebody else's address and accept.

#### Supabase auth redirects: the silent failure

The sign-up-confirmation and password-reset e-mails carry a `redirect_to` built
from `VITE_SITE_URL`. GoTrue honours it **only** when it matches the project's
Redirect URLs allow list. On a miss it silently discards the value and sends the
user to the Site URL instead. Nothing fails loudly: the e-mail still arrives, the
link still works, the user just lands on the wrong page. There is no console
error, no failed request, and no build-time signal.

Two settings must therefore agree, in **Dashboard > Authentication > URL
Configuration**:

| Setting | Value | Why |
| --- | --- | --- |
| Site URL | `https://prumoai.vercel.app` | The fallback target. Must be a public origin: pointing it at the project-scoped `prumo-*.vercel.app` domain sends users into Vercel's Deployment Protection login wall. |
| Redirect URLs | `https://prumoai.vercel.app/**`, `http://localhost:8080/**` | The allow list. **The `/**` suffix is load-bearing** — a bare `http://localhost:8080` does not match `http://localhost:8080/auth/reset-password`. Local dev runs on 8080 (`vite.config.ts`), not Vite's default 5173. |

This has broken three times, always through domain drift
(`prumo` -> `prumo-alpha` -> `prumoai`). To check a redirect target after a
domain rename, ask GoTrue directly — a deliberately invalid token is read-only,
so no e-mail is sent and no auth state changes:

```bash
curl -sSI "https://<project-ref>.supabase.co/auth/v1/verify?token=invalid&type=recovery&redirect_to=https%3A%2F%2Fprumoai.vercel.app%2Fauth%2Freset-password" | grep -i '^location'
```

If the `location` echoes the URL and path you sent, it is allow-listed. If it
returns anything else, that something else is the Site URL and your redirect was
discarded. (`otp_expired` in the fragment is the expected response to the
invalid token; read the host and path only.)

`AuthProvider` also routes to the reset form whenever Supabase emits
`PASSWORD_RECOVERY`, so a same-origin allow-list miss degrades to a redirect
rather than to a silent sign-in. That safety net cannot cover a cross-origin
fallback: the PKCE verifier lives in the requesting origin's `localStorage`, so
a local-dev request falling back to the production Site URL still fails. Keep
both origins allow-listed.

## Migrations

Alembic runs automatically as part of `prumo-web`'s Dockerfile `CMD`,
followed by the privilege apply step and the seed, which converges the
global template catalogue on every deploy:

```text
python -m app.migrate && python -m app.infrastructure.privileges apply && python -m app.seed && gunicorn ...
```

`python -m app.migrate` is `alembic upgrade head`, tried again when a lock was in
its way. The worker of the previous version may hold a table for longer than a
migration's `lock_timeout` (10 s). On SQLSTATE `55P03` (lock timeout) or `40P01`
(deadlock) it waits 10 seconds and tries again, 6 attempts at most, about 2
minutes in all. Each failed attempt rolls back whole. The log says
`migration_lock_busy` with the attempt number and the SQLSTATE, and
`migration_gave_up` after the last one; the container then exits. Any other error
ends the boot at once. Until the upgrade is done the new container does not answer
`/health`. The repository does not say how long the platform waits for it: if a
deployment is given up while the log still says `migration_lock_busy`, deploy
`prumo-web` again.

The privilege step makes the ACLs of `public` equal the checked-in manifest
(`docs/reference/migrations.md` § Privilege manifest). It fails the boot when
a table, sequence or function is not in the manifest, or a grant cannot be
changed by the migration role.

The seed is idempotent end to end — every template seeder early-returns on
an existing row and the instruction backfill is fill-if-null — so a deploy
installs newly added global templates without a manual step and never
touches existing rows. A seed or migration failure aborts the boot: the
container exits before gunicorn binds, so the new build never serves: the
health probe fails and Coolify keeps the previous container. Read the
deployment status and `/health` to see it (§ Rollback).

The worker does NOT run Alembic or the seed — its entrypoint replaces the
`CMD`.

### The worker waits for its schema

One push starts web and worker separately, so a new worker can be up before web
has migrated. Before it takes a job, the worker compares the revision in the
database with the Alembic head of its own image (`app/worker/schema_gate.py`). It
reads over the engine its tasks use, so it connects exactly when a task can:

| Database | Worker | Log event |
| --- | --- | --- |
| at the head | starts at once | none, or `worker_schema_ready` after a wait |
| behind | looks again every 5 seconds, without a limit | `worker_schema_waiting` with `pending_revisions`, at the start and once a minute |
| cannot be read for any reason (out of reach, wrong password, an option in `DATABASE_URL`, no answer in 10 seconds, no right on `alembic_version`) | the same | `worker_schema_waiting` with `error_type` |
| ahead (a revision this image does not know) | stops at once, exit code 1 | `worker_schema_ahead` with `unknown_revisions` |
| not looked at: the Alembic scripts of the image cannot be read | stops at once, exit code 1 | `worker_schema_unreadable` with `error_type` |

While it waits, or after it stopped, jobs stay in Redis. It gives no sign of life,
so `/health` says `worker_ready: false` once the sign of the previous worker
expires (3 minutes). The container of a waiting worker stays up. A worker that goes on
waiting with `pending_revisions` means that `prumo-web` has not migrated: read web's
deployment log, not the worker's. With `error_type`, the worker cannot connect or
cannot read the revision, and the type tells which: check its `DATABASE_URL`, then the
rights of its role on `alembic_version`. A name lookup that hangs can delay the next look
by up to 5 minutes. A worker that stopped on `worker_schema_ahead` needs the image of the
version that migrated. With `SUPABASE_ENV=local` the worker looks once, logs
`worker_schema_not_ready_local` and starts, whatever it found: worktrees share the
local database, and another branch may have moved it ahead.

### Before you promote

1. No import is running: no `article_sync_runs` row of `zotero`, `pubmed` or
   `clinicaltrials` is `pending` or `running`.
2. The AI is not reading records for the screening of any project.
3. Promote.
4. `/health` shows the new commit in `commit`, and `checks.worker_ready` is `true`.
   Read it again after 3 minutes: until then the sign may be the previous worker's.

An import that runs through the deploy can hold a table the migration needs.

### Adding a migration

1. Create it locally: `cd backend && alembic revision --autogenerate -m "description"`.
2. Test locally: `alembic upgrade head` against the local stack.
3. Open a PR to `dev`. Once merged, promote `dev → main` via a merge-commit PR, not a fast-forward push (see the deploy-release skill runbook for the commands). Coolify then deploys `prumo-web`, which runs Alembic before booting gunicorn.

Auth/storage migrations (`supabase/migrations/`) are authored with the
Supabase CLI (see `docs/reference/migrations.md`) and deployed by the same
`main` push, through the Supabase GitHub integration on `prumo-sa`. Its
`Supabase Preview` check on the `main` commit is not a required context, so
read it after any promotion that touches `supabase/`. Never apply one through
the Supabase MCP `apply_migration`: it records a generated version that does
not match the file, and every later integration deploy fails on the mismatch.

## Rollback

If a deploy breaks production:

1. **Fast path**: in Coolify → `prumo-web` (and `prumo-worker`) →
   Deployments → **Rollback** to the previous image. Coolify keeps earlier
   images on the VPS, so this does not rebuild. A migration that already ran
   makes an older web image exit at boot (Alembic cannot locate the revision): roll
   forward instead, or run `alembic downgrade <prev>` with the new image first. An
   older worker image stops at boot for the same reason, logs `worker_schema_ahead`,
   and takes no job.
2. **Slow path** (full revert): revert the bad commit on `dev` and promote
   it to `main` through the normal PR; Coolify deploys the revert.

To roll back the frontend, promote the previous deployment in Vercel.

**Rolling back past "Try another question"** takes no schema step, but the
previous API cannot read its error codes. First, with web and worker stopped:

```sql
UPDATE public.protocol_drafts SET error_code = 'STOPPED' WHERE error_code IN ('DRAFTED_AGAIN','QUESTION_CHANGED','SCREENING_BEGUN','PROTOCOL_QUESTION_LIMIT')
```

Open `suggest` rows need nothing: the previous worker ends one `failed` and writes
nothing.

**Rolling back past the final mark** (migration 0113) takes one schema step, and **the
marks are lost**; the protocol versions stay. Stop web and worker, run
`alembic downgrade 0112_search_strategies` with the **new** image, then start the previous
one. Nothing may write a draft or a mark meanwhile. The step also rewrites drafts that
failed with `PROTOCOL_FINAL` to `STOPPED`, which the previous image can read.

**Never roll back past automatic screening entry** (migration 0114). The previous image
reads a full-text record as "sent by a manager", and the trigger makes one at the first
include: it would show one reviewer a colleague's answer. Roll forward. The downgrade keeps
every record it added, so it does not make the previous image safe.

**After the saved search strategies** (migration 0116), roll forward: an older web image
exits at boot. An older image also answers 503 for a strategy with a peer review.

**The duplicate label `translated_title`** (migration 0118) is known to every reader before
any rule writes it, because a web or worker process that meets a label it does not know fails.
So the release with 0118 must be live on web **and** worker before the release whose rules
write the label (rule version 3) is deployed. Going back from that one to this one needs no
schema step: this image reads the pairs, and its next check replaces them.

**Rolling back past migration 0118** always takes one schema step: the image before it does not
boot on this schema, and could not read a pair with the label. Stop web and worker, run
`alembic downgrade 0117_feedback_report_source` with the **new** image, then start the previous
one. The waiting pairs with the label go; every answer stays. The step now also undoes 0120 and
0119, with the losses named below.

**After sorting** (migration 0119), roll forward: an older web image exits at boot, and going
back past 0119, which the step to 0117 above now also does, loses every person's order and the
mark of which answers a sorted list brought. The answers stay. A worker that does not know the
task yet drops it; an answer asks again after five minutes.

**After the key terms** (migration 0120), roll forward: an older web image exits at boot, and
going back past 0120, which every step above now does first, drops every key term that people
added, hid or used and every run of suggested ones. The answers and the protocol, with the terms
read from it, stay. A worker that does not know the task yet drops it; the run reads as stopped
after five minutes and can be asked for again.

**After the AI match** (migration 0121), roll forward: an older web image exits at boot, and
going back past 0121, which every step above now does first, drops every consent, every record of
who saw an AI result and every reading made under a consent, and turns the AI off. The answers and
who decides stay, but Methods can no longer say which answers came after seeing the AI.

**After AI first** (migration 0122), roll forward: an older web image exits at boot, and going back
past 0122, which every step above now does first, turns each choice of One person, AI first into the
AI match after the answer and drops the marks of which records it had placed and which suggestions
people had seen. The answers and the readings stay.

**After the random check** (migration 0123), roll forward: an older web image exits at boot, and
going back past 0123, which every step above now does first, drops every random check with its
order and its result. The answers given during one stay, and the AI match they did not see is shown
again.

**After AI only** (migration 0124), forward only once a result was accepted: an older image cannot
read the choice `ai_only`, so its screening pages fail. Going back past 0124, which every step above
now does first, drops every decision of the AI alone, and One person decides instead. The answers of
people stay; the records only the AI had decided wait again, and a report it had kept stays enrolled
at full text. A worker that does not know the task yet drops it; a manager presses Continue.

**After invitations** (migration 0125), roll forward: an older web image exits at boot, and going
back past 0125, which every step above now does first, drops every invitation. Everybody who
accepted one stays in the project. A browser tab opened before the deploy cannot add, change or
remove members until it is reloaded.

## Backups

The Supabase free plan has no downloadable backups, so the Coolify service
`prumo-backup` (a `postgres:17-alpine` container that only sleeps) runs the
scheduled task `pg-dump-daily` at 06:00 UTC. It `pg_dump`s
`DIRECT_DATABASE_URL` in custom format into the `prumo-pg-backups` volume as
`prumo-<UTC timestamp>.dump`, checks the archive with `pg_restore -l`, and
deletes dumps older than 14 days. The script lives in the service's compose
entrypoint (`/usr/local/bin/prumo-backup`). Postgres only: Storage objects are
not in the dump. The volume is on the same VPS, so this covers Supabase data
loss, not loss of the VPS.

Restore into an empty database (never over prod without a ruling):
`pg_restore --no-owner --no-privileges -d "<target url>" prumo-<ts>.dump`.

`--no-privileges` drops every ACL, and Supabase's default privileges then
grant every restored table and function to `anon` and `authenticated`:
each REVOKE a migration made is gone (the advisors show every
`SECURITY DEFINER` function executable by `anon`). Before the first deploy
after a restore, run
`cd backend && uv run python -m app.infrastructure.privileges check`: it is
read-only (safe against production), prints the statements `apply` would run
and anything that blocks it, and exits 1 until nothing would change. Right
after the restore, and before the app takes traffic, run
`cd backend && uv run python -m app.infrastructure.privileges apply` against
the target (the first deploy boot does it too). It revokes the extra grants
and prints each change; a second run prints `privileges: no changes`.

## Deploys are triggered by

`prumo-web` and `prumo-worker` are wired to `raphaelfh/prumo` branch `main`,
base directory `/backend`, build pack Dockerfile. A GitHub repository webhook
(`push` events) posts to Coolify's manual GitHub endpoint
(`/webhooks/source/github/events/manual`); both applications hold the same
manual webhook secret, so one push deploys both, and Coolify ignores pushes to
any other branch.

- Push to `main` → Coolify builds and rolls out both applications, each from
  its own build of the same Dockerfile. Coolify does **not** wait for CI: the
  required checks on the `dev → main` promotion PR are the gate, so never
  push to `main` outside a promotion (bash-guard denies it).
- Push to `dev` → no deploy. Use `dev` for staging-style integration;
  promote `dev → main` to ship — via a merge-commit PR, not a
  fast-forward push (`main` carries merge commits dev lacks). See the
  deploy-release skill for the commands + runbook.
- A missed webhook (no deployment for the main SHA) is recovered by a manual
  **Deploy** of both applications in Coolify; it builds the current `main`
  head, so it ships only what was already promoted.

### What CI gates the deploy on

The required checks on the `dev → main` promotion PR are the only gate:
Coolify deploys whatever lands on `main`. They are defined in
[`ci.yml`](../../.github/workflows/ci.yml):

1. **`backend-lint`** — ruff lint and format, the mypy ratchet (an error whose
   file and code are not in `backend/.mypy_baseline` fails) and the vulture
   dead-code ratchet (`backend/.vulture_baseline`).
2. **`fitness`** — every fitness function in `scripts/fitness/`
   (what each one checks: [`scripts/fitness/README.md`](../../scripts/fitness/README.md)).
   The `.baseline` files hold the accepted old violations and only shrink; a
   new violation blocks the merge.
3. **`backend-test`** — joins the four `backend-test-part` jobs, which run the
   suite at the same time (`scripts/ci/backend_test_part.py` deals out the
   files), and fails if one did. Three coverage gates over the joined result:
   - **Global ratchet** (`--fail-under=62`): floor that only ever
     goes up. **Never lower this once raised** — if a PR drops coverage, the
     PR adds tests, not a relaxed gate.
   - **Diff coverage** (`PRUMO_DIFF_COVERAGE_MIN`, default 80%, PR-only):
     the lines a PR introduces must be ≥80% covered. Catches "new code
     without tests" before the global ratchet notices the dip.
   - **Critical-path aggregate** (`PRUMO_CRITICAL_COVERAGE_MIN`,
     default 85%): the modules listed in `backend/.coverage_critical`
     (autosave write path, run lifecycle, HITL session opener, auth
     deps, coord coherence, run lock, review service, proposal repo)
     aggregate to ≥85%. Bug there = data loss / BOLA / HITL state
     corruption.
4. **`backend-e2e`** — `pytest -m e2e`.
5. **`backend-build`** — Docker image build.
6. **`frontend-lint`**, **`frontend-test`**, **`frontend-build`**,
   **`api-contract`** (generated types match the backend) and
   **`frontend-e2e-ephemeral`** (joins the `frontend-e2e-part` jobs;
   self-provisioned stack, no secrets needed).
7. **`docs-ci`** — path-filtered; it gates the PR when docs change.

After a deploy, the `post-deploy-smoke` workflow (push-triggered +
every 6 hours) verifies prod in three layers; a failure emails the
owner. It is the deploy safety net, not a gate.

1. **Reachability** — `/health`, the frontend root, and a CORS preflight
   from the prod origin.
2. **Deployed commit** — `/health.commit` (Coolify's `SOURCE_COMMIT`,
   surfaced via `settings`) must equal the promoted SHA. Reachability alone
   cannot tell a fresh deploy from one stuck on an older commit or a failed
   build. **Only the 6-hourly scheduled run fails on a mismatch.** A
   push-triggered run polls (up to ~10 min) and then merely warns, because
   it races the build it is verifying; the scheduled run checks a settled
   deploy. When `backend/` is the same in both commits, the scheduled run
   warns too: the deploy was missed, but the server runs the right code.
3. **Worker** — `/health.checks.worker_ready` must be `true`; again only
   the scheduled run fails.

There is deliberately **no credentialed probe and no Playwright suite
pointed at prod**. An authenticated probe was built and then removed
(2026-08-23): beyond layer 1 it only adds the narrow delta between "JWKS
loaded at boot" (already reported by `/health.checks`) and "a freshly
minted token is accepted", which does not pay for a permanent production
password living in CI — nor for a `::warning::` on every run while it sits
without credentials, which is how a warning stops being read. The former
`remote-smoke` project dispatched a real AI extraction (LLM spend + a run
left behind per execution) and had never run in CI — no secrets were ever
provisioned — so it silently self-skipped to a green "pass".

Override the env-driven thresholds via repo variables
(`PRUMO_DIFF_COVERAGE_MIN`, `PRUMO_CRITICAL_COVERAGE_MIN`) when
deliberately experimenting; do not edit `ci.yml` for one-off tweaks.
