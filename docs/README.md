---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Documentation Index

This tree follows the [Diátaxis](https://diataxis.fr) framework. Pick the
quadrant that matches what you need.

## Tutorials — *learning by doing*

> Start here if you are new. Each tutorial takes you from zero to a
> known-good outcome.

*None yet — see the root [`README.md`](../README.md) for setup until a real
tutorial lives here.*

## How-to guides — *task recipes*

| Guide | When to read |
| --- | --- |
| [Seed the database](./how-to/seed-database.md) | After `make reset-db` or when bootstrapping a new env |
| [Use the agent skills](./how-to/use-agent-skills.md) | Choosing which Claude Code skill to run at each step of a change |
| [Connect an AI agent](./how-to/connect-an-ai-agent.md) | Connecting Claude (web, desktop, phone) from the Protocol page without a token, or Claude Code, Cursor, VS Code and Gemini CLI with a personal access token |

## Reference — *information lookup*

| Reference | What's inside |
| --- | --- |
| [Deployment](./reference/deployment.md) | Topology, env vars, rollback, Coolify specifics |
| [Migrations](./reference/migrations.md) | Alembic vs Supabase split, squash recipe, RLS conventions |
| [Constitution](./reference/constitution.md) | Non-negotiable architectural principles (layering, typed everything, split migration ownership) |
| [Extraction + HITL architecture](./reference/extraction-hitl-architecture.md) | Canonical schema, run lifecycle, RLS posture |
| [Project overview](./reference/project-overview.md) | The first page of a project: where a bare address lands, the next step and its order, what each card counts |
| [Screening architecture](./reference/screening-architecture.md) | How the AI takes part in title and abstract screening: tables, the screens and their addresses, who may see a result, the line, second look, Methods |
| [Protocol facts](./reference/protocol-facts.md) | How other modules read the protocol and write its first criteria; criterion ids |
| [Search preview](./reference/search-preview.md) | How other modules count a query in a source without saving anything |
| [Current strategy](./reference/current-strategy.md) | How other modules read the project's saved search strategy |
| [Search log](./reference/search-log.md) | Where searches are kept, who counts the records identified and who reads the count |
| [Test strategy](./reference/test-strategy.md) | Load-bearing tests, pyramid layout |
| [MCP chat eval](./reference/mcp-chat-eval.md) | Chat eval suite for the MCP server: tasks, thresholds, baseline |
| [Comparison of the match rules](./reference/screening-match-comparison.md) | How the AI match did on published reviews before its release, and its limits |
| [Extraction observability](./reference/observability-extraction.md) | Metrics + structured events; debugging extraction latency/errors (browser → API → DB) |
| [CHARMS template (v1.1)](./reference/templates/charms-v1.1-complete.md) | Sections and fields of the global CHARMS template |
| [PROBAST+AI instrument mapping](./reference/templates/probast-ai-instrument.md) | Official Moons 2025 tool → v2 template map: steps, items, judgment flow, who fills what |
| [Puraite competitive benchmark](./reference/puraite-benchmark.md) | Feature, UX, and positioning benchmark of Puraite (Sep 2026 demo + Dec 2026 site) vs. prumo |
| [Puraite UX review](./reference/puraite-ux-review.md) | Adversarial review of workflow ideas and a proposed first implementation package |

## Explanation — *understanding the why*

| Doc | What it explains |
| --- | --- |
| [ADR index](./adr/) | Architecture decisions (MADR 4.0) |
| [Extraction + HITL design rationale](./explanation/extraction-hitl-design-rationale.md) | Why the extraction stack absorbed HITL + QA (the `kind` discriminator) |
| [Roadmap](./ROADMAP.md) | What is open, what was left out on purpose, and the link to GitHub Projects |

## Internal tooling

| Path | Purpose |
| --- | --- |
| [`docs/superpowers/specs/`](./superpowers/specs/) | Design specs of work that is not delivered, or still the design in force |
| [`docs/superpowers/plans/`](./superpowers/plans/) | Implementation plans of work that is not delivered |
| [`docs/superpowers/quality-runs/`](./superpowers/quality-runs/) | Parser bake-offs cited by ADRs, and open runs of the quality autoloop |
| [`docs/superpowers/design-system/`](./superpowers/design-system/) | Component design briefs |
| [`docs/design-references/`](./design-references/) | Visual references (Linear UX) |

## Community files

| File | Lives in |
| --- | --- |
| Contributing | [`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md) |
| Code of Conduct | [`.github/CODE_OF_CONDUCT.md`](../.github/CODE_OF_CONDUCT.md) |
| Security policy | [`.github/SECURITY.md`](../.github/SECURITY.md) |
| Support | [`.github/SUPPORT.md`](../.github/SUPPORT.md) |

## Doc conventions

- Every file under `docs/` carries YAML frontmatter (`status`, `last_reviewed`, `owner`) — the **single source of truth** (the staleness gate reads frontmatter). A visible status line in the body is optional and must not restate `last_reviewed` (the duplicated date drifts).
- The root `README.md` is exempt: it is the GitHub landing page, where frontmatter renders as a table.
- Status values are scoped by layer (enforced by `scripts/docs/check-frontmatter.sh`):
  - **Reference / how-to** (`docs/reference`, `docs/how-to`, `docs/README.md`, `docs/ROADMAP.md`, root `AGENTS.md`): `stable` · `draft` · `deprecated`.
  - **ADRs** (`docs/adr`, MADR lifecycle — see [ADR-0001](./adr/0001-use-madr.md)): `proposed` · `accepted` · `rejected` · `deprecated` · `superseded` · `template`.
  - **Specs / plans** (`docs/superpowers/{specs,plans}`): `draft` · `approved` · `in_progress` · `shipped` · `superseded` · `frozen`. The live folders hold only work that is not delivered, or a design still in force. The PR that delivers a spec or plan sets it to `shipped` and `git mv`s it to `*/archive/` (exempt from the gate), with the links to it; a partly delivered one stays, with one line that says what is open.
- CI (`.github/workflows/docs-ci.yml`) runs markdownlint, cspell and a link check on every PR that touches `**/*.md`; the required `Architectural Fitness` job checks the frontmatter.
- Docs older than 180 days trigger a `staleness` warning (set `STALENESS_FAIL=1` in CI to harden later).
