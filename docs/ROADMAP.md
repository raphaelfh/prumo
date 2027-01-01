---
status: stable
last_reviewed: 2026-12-28
owner: '@raphaelfh'
---

# Roadmap

> **Status:** Stable · Last reviewed: 2026-12-28 · Owner: @raphaelfh

The day-to-day roadmap with status, priority, owner, and target dates lives
on the GitHub Project:

**<https://github.com/raphaelfh/prumo/projects>**

This file records only the **top-level milestones** (one bullet each) — the
"what are we aiming at this cycle?" view, not the issue tracker.

## Current cycle (2026-Q2)

- [ ] **Structured PDF parsing + grounded extraction** — layout-aware parse at ingest, page-anchored evidence, verbatim-verified citations (ADR-0011, ADR-0013).
- [ ] **Quality of extracted data** — refine extraction prompts, add evidence-linked citations, surface page-anchored references in the PDF viewer.
- [ ] **Multi-reviewer reliability** — close the open bugs around inviting reviewers, concurrent assessment, and final-reviewer assignment.
- [ ] **Provider flexibility (BYOK)** — design + ship the Bring-Your-Own-Key flow with audit + per-user rate limits. Slice 1 (provider registry) — see docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-09-12-llm-provider-registry-slice1.md. Slice 2 (connections + per-user engine) — see docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-09-12-llm-provider-registry-slice2.md; audit + rate limits remain.
- [x] **From a raw idea to a consolidated protocol** — eight slices ([design](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md)), with their merge dates:
  - `facts` (2026-12-24, #1153): one interface for other modules to read the protocol.
  - `start` (2026-12-24, #1155): a new project starts from what you want to find out.
  - `frames` (2026-12-24, #1157): the review type is chosen and decides what is needed; scoping reviews; links to look for existing reviews.
  - `texts` (2026-12-24, #1160): starting texts for the methods; a field for the planned use of AI.
  - `ask` (2026-12-25, #1162): a vague idea gets candidate questions before the draft.
  - `again` (2026-12-26, #1166): try another question; only text an idea draft wrote is replaced.
  - `final` (2026-12-26, #1169): the protocol is marked as final; later changes are recorded as amendments.
  - `word` (2026-12-26, #1172): one Export menu, with the protocol as a Word file.

## Deferred to a future spec

Carved out of the template-config redesign (`docs/superpowers/specs/2026-08-05-template-config-ux-redesign-design.md`, §5). The backend half shipped first (server-owned model, per-run engine freeze, key-scope provenance), and **the §5 surface shipped as C1b** (`docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-08-17-c1b-engine-surface.md`): the server-curated catalogue + model picker, the per-project `projects.settings.llm_engine` setting with its one-line attribution, retired-engine blocking (typed 409), and the Fast/Verified selector — **Verified now live** (execution pass shipped 2026-08-17), with the mode enum and `mode_requested`/`mode_executed` provenance keys recorded. Still deferred to their own spec:

- [x] **Verified mode execution** — shipped 2026-08-17 (`docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-08-17-verified-mode.md`): the second same-engine pass annotates each AI value with a `confirmed`/`unsupported`/`uncertain` verdict chip; per-section provenance records `mode_requested`/`mode_executed`/`passes`, degrading to Fast honestly on verify failure.
- [x] **Alternates + custom endpoints (§5, C2)** — shipped 2026-08-18 (`docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-08-17-template-config-c2-alternates-endpoints.md`): manager-curated alternate engines on the stored engine spine (storage + popover only — trigger-time resolution stays §5.1), and project-scoped custom OpenAI-compatible endpoints (`project_llm_endpoints`, migration `0055`) with a day-one SSRF guard, per-row Fernet shared keys, a save-time capabilities probe, and endpoint-backed engines that fail a run with a typed `LLM_ENDPOINT_UNAVAILABLE` rather than falling back to cloud. A local Ollama evaluation (`docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-08-17-ollama-local-eval.md`) exercised the path end to end: it found that `output_mode` does not predict extraction success, so self-hosted local inference stays undocumented as a supported path and the §10 SaaS posture is unchanged.
- [ ] **Reviewer surfaces + trigger-time resolution (§5.1) and the per-field "Probe with another model" side-artifact (§7)** — the per-article cost preview lands with this trigger-time UX.

## Future cycles — designed, not started

- [x] **Screening workflow + imports** — shipped. The `screening_*` module
  (per-project-optional, reusing the extraction HITL/consensus pattern) covers
  PubMed and RIS import, deduplication (certain copies removed by rule, similar
  titles left to a person: ADR 0029), title/abstract and
  full-text screening by one person or two with arbitration, sorting by the
  person's own answers, key terms, PRISMA counts, and an AI that reads titles
  and abstracts beside the people and shows its match after their answer
  ([ADR 0032](adr/0032-ai-takes-part-in-screening.md)). At title and abstract a
  manager may let the AI decide the rest alone, after a random check and with a
  warning ([ADR 0033](adr/0033-ai-only-after-a-random-check.md)). Designed in
  [`docs/superpowers/specs/2026-12-24-screening-rethink-design.md`](superpowers/specs/2026-12-24-screening-rethink-design.md);
  older designs:
  [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-05-03-screening-and-imports-design.md`](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-05-03-screening-and-imports-design.md)
  and
  [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-23-screening-v1-ai-prescreen-design.md`](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-23-screening-v1-ai-prescreen-design.md).
  The AI at full text is designed, not shipped. A rule for when to stop reading
  stays deferred.
- [ ] **General RCT & additional review-type parity** — prumo remains focused on
  prediction, diagnostic, and ML-in-health reviews (`CHARMS`, `CHARMS-MM`,
  `PROBAST`, `PROBAST+AI`, `QUADAS-2`). Expanding to general RCT workflows and
  other review types (`RoB 2`, `ROBINS-I`, `NOS`, `JBI` with per-study tool
  assignment, `NCT`/`DRKS` trial linking, `Clinical Toolbox`, `GRADE`, embedded
  R synthesis, search of further databases (PubMed and ClinicalTrials.gov are searched
  in prumo; the others are searched outside, and a planned one shows in Articles > Sources,
  where its search is logged with its files), and direct OSF/PRISMA-P
  registration integrations) is deferred to a future cycle. The current Protocol is
  one page: every field of the PROSPERO set in one document with a rail that says what is
  missing, Search as a view of it where the search strategy is built, versions with comparison and restore, a final mark with amendments, and Word and Markdown export. Its
  sidebar routing fix shipped (#1104, #1106; background in the [Puraite UX review](./reference/puraite-ux-review.md)).

- [x] **Protocol versions with comparison and restore** — shipped with the one-page Protocol (2026-12-22): every save is a version, two views of what changed, restore as a new version.

- [x] **Database search and query builder** — shipped 2026-12: the search strategy is built one concept at a time in Planning > Search, with counts and real records from PubMed, and saved to the protocol; Articles > Sources runs it in PubMed, searches ClinicalTrials.gov, and shows the other planned databases, where each search is logged with its files; Reporting > Search report says what was searched, where, when and how, to copy as text or Markdown. Designed in
  [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md).

- [x] **Review continuity roadmap** — shipped 2026-12-20 → 2026-12-21: walk a
  review from protocol to reporting without losing the thread. All eleven
  slices landed, each its own PR (#1106–#1117): one project-section resolver
  (`routing`), the article scope endpoint (`scope_api`), the project entry flow
  with one import menu and RIS import (`entry`), one explicit article scope
  (Included reports, All articles, Externally selected) shared by Extraction,
  Quality Assessment, AI batches and export (`scope_ui`), full-text PDF find,
  attach and batch match (full text), reports selected outside prumo
  (`external`), a role-aware Overview (`overview`), the AI pre-screen
  (`ai_prescreen`), related publications grouped into studies (`studies`),
  reporting outputs (`outputs`) and analysis roles with an analysis-ready
  dataset (`analysis`). Designed in
  [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md).
  Studies: a manager links reports of one study from the Related view of an
  article, can reverse a link (the history is kept) and flag a suspected shared
  dataset; the PRISMA tab shows Unique studies as Not verified until a manager
  verifies the links, then the number with the date. Outputs: the PRISMA
  section is now Reporting, with an accessible PRISMA 2020 flow diagram (SVG and
  PNG export, replaced by a warning when the counts do not add up), a Methods
  draft assembled only from stored facts, a search report built from the log of
  searches (added 2026-12), and a manager-only audit log of
  connected-client actions and AI passes with CSV and JSON export; Quality
  gains a Summary view of the finalized consensus judgments, with a
  traffic-light plot for PROBAST, PROBAST+AI and QUADAS-2. Analysis:
  migration `0101_analysis_roles` adds the nullable `analysis_role` and
  `measure` columns to `extraction_fields`; the dataset is built from the consensus export layout.

## Deferred non-goals of the review-continuity roadmap

Recorded so they are not mistaken for omissions (spec §2). None is scheduled.

- [ ] **Open Access retrieval** — fetching full texts automatically; needs a source policy first.
- [ ] **Running searches in other databases** — only PubMed and ClinicalTrials.gov are searched in prumo.
- [ ] **Protocol document import** — reading a protocol from a file into the page. A pasted text is read; a file is not.
- [ ] **Further risk-of-bias instruments** — RoB 2, ROBINS-I, NOS and JBI.
- [ ] **GRADE certainty assessment.**
- [ ] **Embedded R or any in-app estimate** — the analysis slice maps roles, previews and exports only.
- [ ] **Trial-registry (NCT/DRKS) auto-linking.**
- [ ] **Quick-evidence and standalone statistics entry modes.**
- [ ] **PRISMA-trAIce toggle and DOCX/PPTX export** — the protocol's Word file shipped; the toggle and any other DOCX or PPTX export did not.
- [ ] **MCP tools for screening and deduplication.**

## Recently shipped (2026-Q2)

- ✅ Entry-group trees — any repeating section owns children at any depth, several root groups, no `role` (`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-09-03-entry-group-trees-design.md`): B1 ancestry (#816), B2 entry creation (#822), B3 recursive run form (#824), B4 tree-derived exports (#826), B5 migration 0069 (#827), B5b the Config tab at any depth (#828), B6 the model pipeline retired (#829), B7 bulk entry delete (#830); promoted to production in #832 (2026-09-05 → 2026-09-06). §14's prod project delete ran the same day; re-importing projects from the global catalogue is a human step.
- ✅ Entry-group identity + follow-up train — every repeating section is an entry group with a versioned entry key (`is_entity_key`, migrations `0059`/`0066`/`0067`) and a required entry noun (migration `0068`); AI identification, resolution and extraction once per entry; typed `MISSING_ENTITY_KEY` refusal; the manual add dialog asks for the key only; rename/re-key with append-only history; identity E2E on a dedicated fixture project (2026-09-03 → 2026-09-05, #798–#812). Next: the entry-group trees spec (`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-09-03-entry-group-trees-design.md`).
- ✅ PICOT in the AI context — the project's structured review question (`projects.picots_config_ai_review`) now renders into every LLM call as a `Review question and scope:` block, pinned per run under `results.provenance.review_context`; one editor behind a manager-gated `PATCH /projects/:id/protocol`, plus the AI-instruction editor QA templates never had (migration `0064`) (2026-08-30).
- ✅ Table-cell + figure citations — native fitz table-cell grid with cell-scoped entailment (migration `0036`); `figure` region blocks + a "Verify manually" badge for ungroundable values (migration `0037`); P3/P4 of the grounded-extraction citation work (2026-06-29).
- ✅ Stored-markdown ingestion + deterministic citation highlight — `content_markdown` written atomically with blocks (migration `0033`); PyMuPDF free default; highlight anchored by `(page, block_index)`; `pypdf` path removed (2026-06-24).
- ✅ Extraction data-path consolidation — single API read path (ADR 0007); shipped via #228/#324 (2026-06).
- ✅ Extraction-centric HITL unification (2026-04-27).
- ✅ Role column promotion + template clone topological sort (2026-05-18 → 2026-05-19).
- ✅ Render → Railway migration (2026-05-24).

## Archived

For the previous PT/EN mixed roadmap, see git history of
`docs/planos/ROADMAP.md` prior to 2026-05-24.
