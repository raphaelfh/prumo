---
status: shipped
last_reviewed: 2026-12-22
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Review continuity roadmap (Puraite review follow-up) — design

> **Archived: historical record, not the current state.** Shipped in #1106, #1107, #1108, #1110, #1111, #1112, #1113, #1114, #1115, #1116 and #1117.

> **Status:** Approved 2026-12-20 (owner; spec gate reconciled, §9); all eleven slices shipped 2026-12-20/21 (#1106–#1117) · Owner: @raphaelfh ·
> Sources: [`puraite-ux-review.md`](../../../../reference/puraite-ux-review.md)
> ("the review") and
> [`puraite-benchmark.md`](../../../../reference/puraite-benchmark.md). Builds on the
> approved
> [`2026-10-23-screening-v1-ai-prescreen-design.md`](2026-10-23-screening-v1-ai-prescreen-design.md)
> (slice B) and
> [`2026-10-30-extraction-export-options-design.md`](2026-10-30-extraction-export-options-design.md).
> Where this document and the review disagree, this one wins; §3 lists why.

## 1. Intent

A researcher should walk a review from protocol to reporting without losing
the thread: every screen offers the next useful action, the reports chosen in
screening are the reports worked on in extraction, quality assessment, export
and reporting, and every reported number can be reconstructed. prumo already
has most of the engines; the gap is continuity between them.

This is an umbrella spec. It fixes scope, decisions, contracts and delivery
order for eleven slices. A slice plan may hold several tasks; §5 names the
task seams so no task brief exceeds ~300 lines. Each slice gets its own plan
(`docs/superpowers/plans/puraite-roadmap-<slice>.md`) and ships as its own PR.

## 2. Goals, non-goals, anti-goals

**Goals**

1. One URL resolver decides the active project section; a section the rail
   links to can never be rejected by the content.
2. A new or empty project offers import, manual entry and protocol planning,
   and never mistakes a loading or failed read for an empty project.
3. Extraction, Quality Assessment, AI batches and export share one explicit
   article scope: **Included reports**, **All articles**, **Externally
   selected**.
4. Missing full texts are findable and attachable where the work is blocked,
   including a confirmed batch assignment.
5. The Overview tab answers "what do I do next here" per role.
6. AI pre-screen ships as specified in slice B: advisory, hidden by default,
   calibrated.
7. Reports can be grouped into studies by hand, and reporting counts studies
   only from confirmed membership.
8. Reporting outputs exist: PRISMA 2020 diagram, quality summary, audit log,
   methods text.
9. Extracted data can be mapped to analysis roles, previewed and exported for
   external analysis.

**Non-goals (deferred; slice `routing` adds the ones missing from
`docs/ROADMAP.md` to it)**

- Open Access retrieval; direct database search and query builder; protocol
  document import and revision diff; RoB 2 / ROBINS-I / NOS / JBI; GRADE;
  embedded R or any in-app estimate; trial-registry (NCT/DRKS) auto-linking;
  quick-evidence and standalone statistics entry modes; PRISMA-trAIce toggle
  and DOCX/PPTX export; MCP tools for screening and deduplication; fuzzy
  deduplication.

**Anti-goals**

- No AI verdict counts as a human decision; no autonomous exclusion
  (constitution §IX, slice B §2).
- No read exposes a peer decision, a pending state or a conflict to a member
  who may not see it. Every new projection reuses
  `screening_outcome.caller_status` semantics or exposes outcomes only.
- No new direct-PostgREST write for application data (constitution §VI,
  ADR-0007). `RISImportDialog`'s existing row-by-row insert is not extended;
  its migration to a typed endpoint is part of slice `entry`.
- No accordion sidebar and no new top-level rail entry beyond what §4 names. (Superseded for the
  always-open Planning & Protocol group only: the 2026-12-22 design §6.1.)
- No second implementation of an ownership predicate (`backend/AGENTS.md`
  § Ownership guards).
- Known exception carried, not extended: manual article add, article update
  and article-file delete stay on their baselined PostgREST path
  (`articlesService.ts`; fitness baseline `articles`, `article_files`), and
  project create stays on `supabase.rpc`. No slice adds a call to them.

## 3. Corrections to the review (verified against the tree, 2026-12-20)

| Review claim | Tree |
|---|---|
| Protocol routing needs a fix | Hot-fixed in #1104 (`VALID_TABS` derived from `sidebarItems`). Two resolvers and the state-to-URL mirror remain (`ProjectContext.tsx`, `useShellLocation.ts`). |
| Manager entering Screening without setup needs a link | `ScreeningTab.requiredTab` already redirects when `screeningTab` is absent. Gap: explicit `screeningTab` + the `sendBlocker` shown only as a tooltip. |
| PubMed import must become project-scoped | `useImportRunTracker` already runs in `ProjectView`. Only the dialog is owned by `PubMedImportButton` inside Screening. |
| Attach PDF must be added to full text | Attach exists in `ArticleDocumentsBody`; it is hidden behind the PDF toggle because the default view is Abstract when `has_pdf` is false. |
| Loading/error/empty need distinguishing in Articles | Worse than stated: `ProjectView` initialises `articles=[]`, a failed read is a silent `console.error`, a failed project read renders "Project not found". |
| Extraction and Quality use "the project article list" | Four independent loaders: `useProjectArticlesQuery`, `loadExtractionTableArticles`, `HITLArticleTable`'s own fetch, `useProjectWorklist`. |
| Derive the included set from "the existing projection" | No server function returns an included set. Only `articleStage.ts` (client) and `prisma_service` (counts) apply the rule. |
| Export has no scope | `ExtractionExportRequest.article_scope` (`current_list`/`selected_only`) is a UI list-versus-checkbox flag: logged, never used to filter (`# noqa: ARG001` in the Celery task). It is replaced, not joined by a third field. `ArticlesExportDialog`'s unrelated `ArticleScope` type stays. |
| Slice B references | Migration `0095` is taken (head is `0097`); criteria have no `{n, kind}` in the tree, only `inclusion_criteria`/`exclusion` string lists; full-text screening now exists. |

## 4. Navigation

The rail keeps its two sections and gains no accordion. (Superseded: the 2026-12-22 design §6.1
adds one always-open nested group, Planning & Protocol, with no accordion behaviour.) `overview` loses
`comingSoon`. `prisma` is relabelled **Reporting** (id and `R` shortcut unchanged; copy key
`layout.navPrismaReport` renamed `navReporting`, with `tabIdToLabel`, the
copy-key baseline and copy tests updated in slice `outputs`). Extraction,
Quality and Screening subviews use the existing registry
(`frontend/components/layout/sectionViews.ts`); Protocol keeps `?section=`;
Reporting gets a **new** registry entry (`urlParam: reportingTab`, default
`counts`) with its `sectionDescriptionKey`.

| Section | Subviews (new in bold) |
|---|---|
| Overview | single view |
| Protocol | One page; `?section=` scrolls to a heading (superseded row: 2026-12-22 design §6.1) |
| Articles | Library, with one Import menu: PubMed IDs · RIS · Zotero |
| Screening | Duplicates · Title & Abstract (default) · Full text · Settings (unchanged order) + **Calibration** (slice `ai-prescreen`) |
| Extraction | Worklist · Dashboard · Configuration (unchanged) + scope selector + **Analysis** (slice `analysis`) |
| Quality | Assessment · Dashboard · Configuration (unchanged) + scope selector on Assessment and Dashboard + **Summary** after Dashboard (slice `outputs`) |
| Reporting | Counts (existing panel) · **Diagram** · **Methods** · **Audit log** (managers) |

A standalone Linking section is not added. Study membership lives in the
article detail and in Reporting (§5.8).

## 5. Slices

Every slice lists its checkable goal, its contract and its acceptance tests.

**Rules every slice inherits (each is an acceptance item of every slice it
applies to; a plan task names the test):**

- **States.** Every new read renders loading (skeleton, never an empty
  list), error (message + retry), empty (explanatory text), not-found
  (project or row missing or foreign: the existing "Project not found" view /
  a 404-class message naming no foreign field) and unauthorized (the control
  is absent or disabled with a reason; the API answers 403). A component test
  covers each state the slice adds. In-flight writes disable their trigger
  and show progress.
- **Copy.** All strings go through `frontend/lib/copy/`;
  `scripts/fitness/check_copy_keys.py` baseline only shrinks; deleted UI
  deletes its keys.
- **API types.** A slice that changes a route or schema runs
  `npm run generate:api-types` and commits
  `frontend/types/api/{openapi.json,schema.d.ts}`.
- **Dead code.** `npx knip --no-tag-hints`, `npx knip --production
  --no-tag-hints` and the vulture baseline stay at zero/shrinking in every
  slice that deletes or replaces code.
- **New tables.** RLS enabled with policies in the same migration, per
  `docs/reference/migrations.md` (member read via `public.is_project_member`,
  writes through the API only); each table gets an RLS integration test,
  because `check_rls_coverage.py` does not gate these names. Every table
  carries `project_id`. The roundtrip head-pin moves in the same change.
- **Guards.** Each new row-in-parent predicate is one named guard, added to
  the `backend/AGENTS.md` enumeration in the same PR.
- **Query keys.** New reads get a key in the key factories; every mutation
  names the key families it invalidates.
- **E2E.** A slice updates the Playwright flows it breaks (named per slice).
- **MCP.** A slice that changes a request schema or error used by
  `backend/app/api/mcp/` keeps the MCP tool working and maps new errors.

### 5.1 `routing` — one section resolver (frontend)

- New pure module `frontend/lib/projectSection.ts`:
  `resolveProjectSection(searchParams): SidebarTabId`, default `articles`,
  valid ids from `sidebarItems`. `useShellLocation` and `ProjectContext` both
  call it; `useShellLocation`'s own `VALID_SECTIONS` and
  `ProjectContext`'s `VALID_TABS` are deleted.
- `ProjectContext.activeTab` is derived from `searchParams` (no `useState`, no
  render-time sync, no mirror effect). `setActiveTab`
  and `changeTab` have no callers and are both deleted; navigation stays a
  URL write by the sidebar and shortcuts.
- `AppShell` still never imports `ProjectContext`.
- States: unknown `?tab=` → Articles; bare `/projects/:id` → Articles with no
  URL rewrite; a bad `:projectId` keeps the existing not-found view.
- Also in this slice (docs only): add this roadmap and the §2 non-goals
  missing from `docs/ROADMAP.md`.
- Acceptance (`frontend/test/projectSectionNav.test.tsx`, extended): sidebar
  click, `G`+letter shortcut, cold deep link
  `?tab=protocol&section=eligibility`, browser Back restoring the previous
  section, `ProjectSettings` legacy redirect, `screeningTab`/`status`/
  `articleId` reaching their owners, and a redirecting child not being
  clobbered (the hazard documented in `ProjectContext.tsx`).

### 5.2 `entry` — creation, Articles states, one import menu, next actions (frontend + one endpoint)

Plan task seams: `entry-states` (creation, Articles states), `entry-import`
(`ImportMenu`, PubMed dialog lift, RIS endpoint and result state),
`entry-next` (`sendBlocker` links, Go to Screening).

- **Creation.** `Dashboard` create navigates to the returned project id once,
  like `SidebarHeader`. A failed create stays in the dialog. Landing section:
  Articles.
- **Articles states.** `ProjectView` distinguishes project load
  (loading / not-found / error with retry) from article load
  (loading / error with retry / empty). The empty-project state shows only
  after a successful read: primary **Import references** (same menu as the
  toolbar), secondary **Add manually**, plain link **Plan eligibility first**
  → `?tab=protocol&section=eligibility`. The filtered-to-zero state is
  unchanged.
- **Import menu.** One `ImportMenu` component used by the empty state and the
  toolbar: PubMed IDs · RIS · Zotero. `PubMedImportDialog` is mounted in
  `ProjectView` next to the RIS/Zotero dialogs; `PubMedImportButton` in
  Screening opens the same dialog. Each engine keeps its permission policy;
  an item the caller may not use is shown disabled with the reason. Zotero not
  configured keeps routing to `/settings?tab=integrations`.
- **RIS write path.** New `POST /api/v1/projects/{id}/articles/import/ris`
  (member with write role, `ApiResponse` envelope) inserts the parsed batch in
  one transaction per chunk and returns
  `{created, skipped, failed: [{index, reason}]}`. `RISImportDialog` drops
  `supabase.from('articles').insert` and shows a result state (created /
  skipped / failed rows) instead of closing on partial success.
- **Next actions.** After an import with ≥1 created reference the result
  state offers a text link **Go to Screening**; nothing is enrolled
  automatically. `sendBlocker` becomes visible text with one link for a
  manager: full text off → Screening settings; no exclusion reasons →
  `?tab=protocol&section=eligibility`; none ready → text only. A non-manager
  sees text only. `NotSetUp` with an explicit `screeningTab` keeps its
  existing `Open settings` button.
- Acceptance: both create paths open the returned id once; failed create
  stays; slow and failed article reads never render the empty-project state;
  the same three import methods are keyboard-reachable from empty state and
  toolbar; RIS partial failure lists failed rows and keeps created ones;
  backend test for the RIS endpoint covers non-member 404/403, viewer
  refusal, cross-project id, duplicate rows; RIS in-flight state disables
  the trigger; the RIS import invalidates `articleKeys.byProject` and the
  screening key family; component tests for the `sendBlocker` link per
  role, **Go to Screening**, disabled-with-reason import items, and
  `PubMedImportButton` opening the shared dialog; a project read answering
  403 renders unauthorized, not not-found. E2E updated: `projects.e2e.ts`,
  `screening.ui.e2e.ts`.

### 5.3 `scope-api` — included-set resolver (backend)

- `screening_review_service.included_article_ids(db, project_id) -> ScopeResolution`
  built on `assignment_states`. Rule: full text on
  (`full_text_reviewer_count` not null) → full-text outcome `include`; off →
  title/abstract outcome `include`. Never included: removed duplicates,
  `maybe`, pending, conflict, `not_retrieved`, never enrolled, title/abstract
  includes awaiting full text. Outcomes only: no decision, reviewer or
  conflict leaves the function.
- `GET /api/v1/projects/{id}/articles/scope?scope=included|all|external`
  (`require_project_scope`) →
  `{scope, ids, count, screening: "configured"|"unconfigured", awaiting_full_text}`.
  `external` returns 409 `SCOPE_UNAVAILABLE` until slice `external` lands.
  `unconfigured` returns `ids: []` with that state, not an error.
- Registered as the single guard for "article in scope"
  (`backend/AGENTS.md` enumeration, `check_scope_guards.py`).
- Creates the shared fixture module
  `backend/tests/integration/fixtures/review_scope.py` (the eight-report
  project) that later slices import.
- Acceptance (integration, real Postgres): the review's eight-report fixture
  (two final inclusions, one full-text exclusion, one not retrieved, one
  awaiting full text, one unresolved, one removed duplicate, one never
  enrolled) → two ids; the same with full text off; reopened inclusion leaves
  the set; viewer may read; non-member 403/404; unconfigured screening;
  `scope=all` returns every non-removed article; `scope=external` → 409;
  `check_scope_guards.py` passes with the new guard registered.

### 5.4 `scope-ui` — one loader, scope selector, export and batch scope (frontend + backend)

Plan task seams: `scope-list` (loader collapse, `ScopeSelector`, Screening
link) and `scope-run` (export and batch scope, dialog, MCP).

- The four loaders collapse into `useProjectArticlesQuery(projectId, scope)`;
  `loadExtractionTableArticles` and `HITLArticleTable`'s private fetch are
  deleted. `useProjectWorklist` takes the scoped list.
- `ScopeSelector` (Included reports · All articles · Externally selected,
  the last hidden until slice `external`) in Extraction and Quality, backed by
  `?scope=`. Default: `included` when the resolver returns ≥1 id, else `all`.
  It drives worklist, next-article, dashboard denominator, batch preview and
  export candidates, and shows "N reports · M with exportable results".
- States: resolver loading (skeleton, not an empty list); resolver error
  (message + **Show all articles**); screening unconfigured (All articles,
  with a link to Screening settings for a manager); included set empty
  (explanatory text + count awaiting full text); invalid `?scope=` or
  `external` with no selection → falls back to the default with no error;
  export preview loading and error; batch refusal shown as a message naming
  the reports that left the scope.
- Query keys: `articleKeys.byProject(projectId, scope)` and a
  `scopeKeys` factory; `invalidateScreening` also invalidates `scopeKeys`,
  so decisions, arbitration and enrolment refresh the scope.
- Screening gains **Open included reports** → `?tab=extraction&scope=included`
  when the resolver returns ≥1 id.
- **Export.** `ExtractionExportRequest.article_scope` is replaced by
  `scope: included|all|external` (optional). When set, the server resolves
  ids itself in `authorize_export` and again in `build_export`, intersects
  any client `article_ids`, and returns `resolved_count` and
  `omitted: [{article_id, reason}]`. The dialog previews it.
- **Batch.** `CreateExtractionBatchRequest` gains optional `scope`;
  `ExtractionBatchService.create` re-resolves and raises `BatchScopeError`
  naming the ids that left the scope. Ruling: items already running finish;
  queued items of an article that left the scope are not cancelled
  automatically, because prior work is preserved.
- Acceptance: the eight-report fixture shows two rows in both worklists; one
  published extraction → export preview "1 of 2"; reopening an inclusion
  changes the list and keeps the earlier run reachable under All articles;
  batch create with a stale id is refused before the paid start; knip stays
  at zero after the loader deletions; tests for the default rule, the
  Screening link, each `omitted` reason, and queued items surviving a scope
  change. `article_scope` removal covers
  `frontend/types/extraction-export.ts`, `HITLExportDialog.tsx`, the
  export service test and an amendment note in the 2026-10-30 export spec.
  MCP: `tools/ai_runs.py` keeps building the batch request and
  `_ai_run_errors.py` maps the scope refusal. E2E updated:
  `extraction-export.e2e.ts`, `qa-export.e2e.ts`,
  `qa-consensus-ai-trace.e2e.ts`, `extraction-article-pager.ui.e2e.ts`.

### 5.5 `fulltext` — missing PDFs and confirmed batch attachment (frontend)

Plan task seams: `fulltext-inline` (filter, attach, retry) and
`fulltext-batch` (dialog).

- `pdf` filter state is lifted to the URL (`?pdf=missing`) and a
  **Missing PDFs (n)** shortcut sits in the full-text toolbar.
- `FullTextRecordView`: when `has_pdf` is false the abstract view shows an
  inline **Attach PDF** action (same `canAttach` rule) instead of hiding it
  behind the PDF toggle. A missing attachment, a failed parse (with
  **Retry parse** → existing `POST /article-files/{id}/reparse`) and the human
  outcome `Not retrieved` are three distinct states; attaching after
  `Not retrieved` never changes the outcome.
- **Batch attach.** `BatchPdfAttachDialog`: pick several PDFs; the browser
  reads the metadata and the first page of each (`lib/pdfFirstPage.ts`) and
  proposes one report (`lib/screening/reportMatch.ts`, whose header holds the
  rules): by DOI or PMID in the metadata or the file name, by DOI or PMID on
  page 1 when the title there is the report's too, else by the whole title of
  one report without a PDF. Each proposal says what it was matched by. Two that
  fit, and files with no match, are chosen from a list searched by author, year
  and title, reports without a PDF first. Nothing is uploaded before the
  person confirms.
  Confirmed pairs upload through the existing per-article path, three at a
  time, with a per-file result and retry of failed files only. A file whose
  target already has a MAIN is flagged before upload.
- Acceptance: ten files including two ambiguous names, two files proposing
  the same article, one existing MAIN and one parse failure; read-only member
  sees no attach action; an erratum, a comment, a supplement or a paper that
  cites a report is never proposed for it; tests for
  `?pdf=missing` deep link, inline Attach in the abstract view, the three
  distinct states, **Retry parse**, attaching after `Not retrieved` leaving
  the outcome, and "Missing PDFs (0)" as an explanatory empty state.

### 5.6 `external` — externally selected reports (backend migration + frontend)

- Table `external_selections` (`project_id`, `article_id`, `source` text,
  `selected_on` date null, `note` text null, `created_by`, `created_at`;
  unique `(project_id, article_id)`; RLS by project membership; soft removal
  via `removed_at`/`removed_by`, rows are never updated in place otherwise).
  Guard `external_selection_service.owned_selection`.
- `PUT /api/v1/projects/{id}/external-selection` (manager) with article ids,
  source and date, after a preview listing exactly which reports will enter;
  `DELETE` for one article (manager). Import provenance stays separate.
- Reconciliation ruling: an internal screening outcome wins. An article that
  is both externally selected and internally excluded is listed as an
  overlap the manager must resolve; it is not in the `external` scope until
  resolved.
- `scope=external` resolves; the selector's third option appears when the
  project has ≥1 selection.
- PRISMA: externally selected, never-enrolled articles leave `other_removed`
  and appear as a separate count `externally_selected`, labelled
  "Selected outside prumo (source, date)". Historical screening totals are
  shown as "not recorded", never as zero.
- States: preview loading / empty (no reports chosen) / error; a non-manager
  sees the selection read-only with its source and date; an empty selection
  hides the scope option; a foreign article id is 404-class.
- `externally_selected` in `PrismaCountsRead` is owned by this slice;
  `outputs` only renders it.
- Acceptance: manager-only writes (reviewer 403); cross-project article id
  404; the selector shows the third option only at ≥1 selection; PRISMA
  renders "not recorded" for unknown historical totals; overlap listed and excluded from scope; PRISMA fixture with three
  external reports and two internal inclusions; migration roundtrip head-pin
  moved.

### 5.7 `overview` — role-aware Overview (backend read + frontend)

- `GET /api/v1/projects/{id}/overview` (member) returns stage cards built
  only from caller-visible data: protocol (eligibility criteria present,
  registration fields missing count), references (total, removed
  duplicates), screening (configured, caller's `to_screen` count per phase,
  team progress as decided/enrolled with no conflict count for a non-
  arbitrator), full text (missing PDFs), extraction and quality
  (scope count, published count), and one `next_action {label_key, href}`
  chosen for the caller's role.
- Overview tab renders the cards and the single primary next action;
  `ComingSoonPanel` (sole consumer `ProjectView`), `SidebarNavItem.comingSoon`
  and copy key `comingSoonBody` are deleted; `comingSoonTitle` stays
  (`UserMenu`).
- Personal work and team progress are labelled separately and never summed.
- States: loading skeleton, error with retry, new project (the three entry
  actions from §5.2), viewer (cards without actions), non-member (existing
  not-found view). The read is one projection: it fails or succeeds whole.
- Acceptance: manager, seated reviewer, viewer and unseated arbitrator each
  get the expected `next_action`; a reviewer never learns that a conflict
  exists; one request per Overview load; personal and team figures are
  rendered in separate labelled elements (test asserts no summed figure).

### 5.8 `studies` — related publications (backend migration + frontend)

Plan task seams: `studies-api` (migration, service, endpoints) and
`studies-ui` (Related publications).

- Tables `studies` (`project_id`, `label`, `created_by`, `created_at`) and
  `study_reports` (`project_id`, `study_id`, `article_id`, `role`
  `primary|secondary`, `justification` text not null, `created_by`,
  `created_at`, `removed_at`, `removed_by`); one live membership per article;
  history is the append-only rows. Suspected overlap is a separate table
  `study_overlap_flags` (`project_id`, `article_a`, `article_b`, `reason`,
  `status open|dismissed|confirmed`) and never feeds counts.
- Routes, all under `/api/v1/projects/{id}`: `GET /studies` (member);
  `POST /studies`, `POST /studies/{study_id}/reports`,
  `DELETE /studies/{study_id}/reports/{article_id}` (reversal),
  `POST /study-overlap-flags`, `PATCH /study-overlap-flags/{flag_id}` and
  `PUT /reporting/reconciliation` (sets or clears
  `settings.reporting.studies_reconciled_at` through
  `ProjectRepository.update_settings_key`) — writes are manager-only.
  Guards: `study_service.owned_study`, `study_service.owned_overlap_flag`.
- States: search loading / no results / error; a non-manager sees
  memberships read-only; history list empty state.
- Article detail gains **Related publications**: search a report in the
  project, compare identifiers side by side, confirm with a justification,
  reverse with history. Per-report decisions and evidence are untouched.
- `studies_included` = distinct studies among included reports, where a
  report with no membership counts as its own study **only** when the manager
  has marked membership reconciled for the project
  (`projects.settings.reporting.studies_reconciled_at`). Until then every
  output shows "unique studies: not verified".
- Acceptance: cross-project link refused; conflicting assignment refused;
  reversal keeps history; abstract + paper of one study → two reports, one
  study; a shared dataset flagged but not merged; blinded reads unchanged;
  `studies_included` is null before reconciliation and a number after;
  primary/secondary role stored and shown; a second live membership for one
  article is refused by a constraint; reviewer write → 403.

### 5.9 `ai-prescreen` — slice B (backend migration + frontend)

Ships
[`2026-10-23-screening-v1-ai-prescreen-design.md`](2026-10-23-screening-v1-ai-prescreen-design.md)
slice B as written, with these amendments:

1. Migration takes the next free revision (≥ `0098`), not `0095`.
2. Criteria identity: the run's `prompt.criteria` snapshot is built from the
   protocol at kickoff as `[{n, kind, text}]`, `n` by position within
   `inclusion` then `exclusion`, `kind` from the list it came from. No schema
   change to the protocol.
3. Suggestions, runs and calibration are scoped to the `title_abstract` phase.
4. The suggestion panel groups criteria in six buckets (kind × verdict) and
   shows completed, failed, no-abstract and unprocessed separately, reusing
   the status language of `BatchDetailsSheet.tsx`.
5. `ai_visible` is flipped by a manager only; a manager who is also a seated
   reviewer keeps blinding on their own undecided records.
6. Keyword highlighting is out of this slice.

Acceptance: slice B §12 test list plus: a hidden or failed suggestion never
changes a decision payload; calibration matches a hand-computed 2×2 fixture;
the criteria snapshot numbers inclusion then exclusion and survives a later
protocol edit; a full-text assignment never receives a suggestion; the six
buckets render from a fixture with every kind × verdict; a manager seated on
an undecided record gets no suggestion in the payload while `ai_visible` is
off for them. States follow slice B §10 plus the inherited rule. The plan has
separate backend and frontend task briefs; the seam is the routes of slice B
§9. One PR.

### 5.10 `outputs` — Reporting (backend reads + frontend)

Plan task seams: `outputs-diagram`, `outputs-quality`, `outputs-audit`,
`outputs-methods`.

- **Diagram.** PRISMA 2020 flow rendered as accessible SVG from
  the existing `GET /projects/{id}/prisma` (`PrismaCountsRead` extended), with
  the counts table kept. New fields: `screened_decided`
  (title/abstract assignments with an outcome) beside today's `screened`,
  and `studies_included` or `null` + "not verified"; it renders
  `externally_selected` from slice `external`.
  Pending/conflict stay merged and unexposed. Arithmetic invariants are
  asserted server-side and a broken invariant renders a visible warning
  instead of a diagram. Export SVG and PNG.
- **Quality summary.** `GET /api/v1/projects/{id}/quality/summary?scope=…`
  returns the domain × report matrix and overall judgment reusing
  `exports/extraction/appraisal_summary.py`; the Summary subview renders a
  table and a traffic-light plot for PROBAST, PROBAST+AI and QUADAS-2, with
  SVG export. The client stops hand-mirroring the judgment vocabulary.
- **Audit log.** `GET /api/v1/projects/{id}/audit` (manager), paginated, over
  `agent_actions` and `ai_usage_ledger` with human attribution
  ("Ana Silva via Claude"). Raw LLM inputs and `before`/`after` payloads are
  not returned, only tool, outcome, target and counts. CSV/JSON export.
- **Methods.** `GET /api/v1/projects/{id}/reporting/methods` (member)
  returns the facts; the subview renders a copyable paragraph built only
  from stored rows:
  sources and import dates, deduplication, reviewers per record, conflict
  handling, full-text retrieval, external selection, AI use (slice B §8).
  A fact with no stored row reads "not recorded".
- Acceptance: fixtures for pending, conflict, full text off, not retrieved,
  external selection and two reports of one study; diagram numbers equal
  the table; non-manager 403 on audit; no audit row leaks another project;
  SVG/PNG export round-trips; a broken invariant fixture renders the
  warning; audit CSV/JSON export; a serializer test proves no `input`,
  `before` or `after` field is returned. States: diagram loading/error;
  audit empty and paginated; quality summary with no appraisal template
  (link to Configuration for a manager) and with no report in scope.

### 5.11 `analysis` — analysis readiness (backend migration + frontend)

Plan task seams: `analysis-template` (migration, template version),
`analysis-preview`, `analysis-export`.

- `ExtractionField` gains optional `analysis_role`
  (`estimate|lower|upper|se|n|events|cohort|model|timepoint|outcome|none`)
  and `measure` (free text, e.g. `c-statistic`), shipped as a new template
  version per the export spec; existing versions are untouched.
- Extraction **Analysis** subview: choose outcome, time point, model and
  validation cohort; preview one row per analysis unit with a link to the
  evidence for each value; flag missing uncertainty, incompatible units and
  rows sharing a study or an open overlap flag.
- Export shape `analysis`: tidy rows + data dictionary + an explicit list of
  omitted rows with reasons. prumo computes no estimate.
- Acceptance: one prediction-model fixture and one diagnostic fixture; a
  value traces to its evidence anchor; a unit mismatch and a repeated cohort
  are flagged; a template without roles shows a setup state linking to
  Configuration; the role enum is validated; an existing template version
  is byte-identical after the migration; missing uncertainty and an open
  overlap flag are each flagged; loading, error and no-extracted-values
  states. Docs: bump the migration-head line and `last_reviewed` in
  `docs/reference/extraction-hitl-architecture.md`. MCP: template tools
  accept the additive fields.

## 6. Delivery order

Waves, as the `ship.sh` manifest. A boundary exists only where a slice needs
another slice's code on `dev`; migrations are never in the same wave.

```text
routing,scope-api | entry | scope-ui | fulltext | external | overview | ai-prescreen | studies | outputs | analysis
```

| Slice | Layer | Migration | Depends on |
|---|---|---|---|
| `routing` | FE | no | — |
| `scope-api` | BE | no | — |
| `entry` | FE + 1 endpoint | no | `routing` |
| `scope-ui` | FE + BE | no | `scope-api`, `routing` |
| `fulltext` | FE + 1 endpoint | no | `entry` |
| `external` | BE + FE | yes | `scope-ui` |
| `overview` | BE + FE | no | `scope-ui`, `fulltext`, `external` |
| `ai-prescreen` | BE + FE | yes | — (placed after `overview` to keep migrations linear) |
| `studies` | BE + FE | yes | `external` |
| `outputs` | BE + FE | no | `studies`, `ai-prescreen`, `external`, `scope-ui` |
| `analysis` | BE + FE | yes | `studies`, `scope-ui` |

Only wave 1 is parallel: `routing` (frontend shell files) and `scope-api`
(backend + generated API types) share no file. Every later slice changes the
API types or the Screening/`ProjectView` files of its neighbour, so the rest
is serial.

Ceiling: `prod`. One promotion `dev → main` after the last slice lands.

## 7. Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Whole roadmap in one spec, eleven slices | Owner, 2026-12-20. |
| 2 | External selection is in, as the last scope slice | Owner. It is the "join at extraction" wedge. |
| 3 | Full text: shortcut + confirmed batch attach; no Open Access retrieval | Owner. No OA code exists; it needs a source policy. |
| 4 | Related publications ship now, before reporting counts studies | Owner. Avoids labelling reports as studies. |
| 5 | Analysis: roles + preview + export, no computed estimate | Owner. |
| 6 | Create lands on Articles; empty primary action is Import | Review §First package; the Protocol link covers planners. |
| 7 | Scope lives in the URL; default `included` when non-empty | Shareable, no per-user state to migrate. |
| 8 | Title/abstract `maybe` with full text off is not included | It is not a final inclusion; the UI says how many are in that state. |
| 9 | Internal outcome wins over an external selection; manager-only writes | Preserves the screening record as the source of truth. |
| 10 | Audit log is manager-only and returns no raw payloads | `agent_actions.input` may hold sensitive text. |
| 11 | Traffic light covers PROBAST, PROBAST+AI, QUADAS-2 only | Scope decision 2026-12-17 (prediction/diagnostic focus). |
| 12 | `prisma` section is relabelled Reporting, id unchanged | No URL or shortcut breaks. |

Decisions 6–12 were taken from the review and the tree without a direct owner
answer; the owner approves or amends them when approving this spec.

## 8. Risks

- **Scope drift between surfaces** (the incident this roadmap removes): one
  resolver, one guard, re-resolved at execution; fixtures shared across
  slices in `backend/tests/integration/fixtures/review_scope.py`.
- **Blind leaks** through new projections (`overview`, `scope`, `match-files`,
  `audit`): every slice carries an authorization test per role.
- **Stale cache** after scope-changing mutations: decisions, arbitration,
  enrolment and external-selection writes invalidate the scope key family.
- **Migration ordering** across four migration slices: one per wave, each
  moving the roundtrip head-pin.
- **Size**: `ai-prescreen` is large; its plan may split into backend and
  frontend tasks but ships as one PR per slice B §11.

## 9. Spec gate

Reconciled 2026-12-20 against the tree by a read-only seat: section view
registry order and Quality `dashboard` view, resolver module path, dead
`setActiveTab`/`changeTab`, `article_scope` semantics, studies routes, role,
guards and RLS, the reconciliation write path, `externally_selected`
ownership, per-slice states and acceptance tests, cross-cutting gates (copy
keys, API types, knip/vulture, query keys, E2E, MCP, docs), and the false
wave-disjointness claim (waves 2 and 3 serialized). The ROADMAP non-goals
are added by slice `routing`.
