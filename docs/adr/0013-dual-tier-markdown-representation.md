---
status: accepted
last_reviewed: 2026-10-18
owner: '@raphaelfh'
adr_number: '0013'
---

# Dual-tier markdown representation of a paper

> **Status:** Accepted · Date: 2026-06-19 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Update (2026-06-24, shipped)

The free tier is now a **stored** `article_files.content_markdown TEXT` column
(migration `0033_article_markdown_cols`), written **atomically** with
`article_text_blocks` inside `DocumentParsingService.parse_article_file` via
`render_blocks_to_markdown(blocks)` in a single transaction protected by an
advisory lock. A companion `content_version INT` column increments on every
rewrite, so drift between the stored string and the blocks is structurally
impossible.

The earlier wording — "derived on demand (cached per `content_version`,
recomputed only when blocks change) — no column" — is superseded.

**Parser default.** `PARSER_BACKEND` now defaults to `pymupdf` (base PyMuPDF /
`fitz`, real bbox). The `auto` value resolves to LlamaParse if a `llama_cloud`
key is available, otherwise to `pymupdf`. Docling is opt-in only (explicit
`docling` selection). The earlier text saying `auto` falls back to self-hosted
Docling is superseded.

**Highlight.** Evidence anchors persist `block_ids` (block_index values,
alias `blockIds`); the suggestions payload carries `evidence.blockIds`; the
reader locates by `(page, block_index)` first (`findBlockByIndex`), with a
quote-match fallback. Highlight in the markdown path is therefore deterministic,
superseding the "canvas-only" caveat for the markdown reader.

The enriched tier (vision-enriched blocks + stored `markdown_enriched`) has not
yet been built.

## Amendment (2026-10)

**Block refs in the prompt projection.** The extraction prompt's article text
prefixes every kept block with its citation ref and a space: `[p{page}·b{block}]` before a
paragraph or caption, after the marker of a heading (`## [p1·b0] Methods`) or a
list item (`- [p2·b2] item`), and a range ref `[p{page}·b{first}–b{last}]` on
its own line above a coalesced table. This is the same locator vocabulary
`get_article_text` already prints and evidence cites, from one formatter
(`chunk_locator_prefix`, with `block_range_prefix` as its table form).

**Prompt-only.** The refs exist only in the prompt. `content_markdown` and the
reader are byte-identical to before; a golden test pins the reader projection.

**Still one serializer.** `render_blocks_to_markdown` takes a `block_refs`
flag (off by default) rather than a second codepath, so the prompt's tables and
the reader's tables stay the same GFM. The refs count against the assembly
budget because the budget measures the serialized text.

**Every prompt is assembled from blocks.** The shortcut that sent the stored
`content_markdown` as the prompt when it fit the token budget is removed; the
prompt is always built by the section-aware assembler over the persisted
blocks. The system prompts say what a ref is; prompt versions change
accordingly.

## Context and Problem Statement

ADR 0011 makes `article_text_blocks` (per-block text + `char_start`/`char_end` +
`bbox`) the canonical substrate for grounded extraction and for pixel-bbox
highlight. Separately we want a **markdown rendering** of each paper that (a) can
serve as an LLM-extraction input and (b) appears in the reader **as an option
alongside the PDF** — a clean, human-readable view that doubles as the model
input.

A tempting framing is "point an LLM at MarkItDown to get high-fidelity
markdown." That is **wrong for tables and layout**: MarkItDown's PDF path is
pdfminer plain text, and its `llm_client`/`llm_model` only *describe images* and
(via `markitdown-ocr`) OCR image regions — it does not improve table or section
structure. In our 8-paper bake-off MarkItDown emitted **no `#` headings** (section recall
0.000) and recovered only part of the table cells (see the pilot run). MarkItDown's only real
high-fidelity PDF route is `docintel_endpoint` (**Azure Document Intelligence**,
a paid cloud parse) — not an "LLM tier." High-fidelity markdown
comes from a **structure parser** (e.g. Docling `export_to_markdown`) or a
**vision-LLM pass** — the same engines ADR 0011 already evaluates.

Two facts constrain the design: the frontend has **no markdown renderer and no
HTML sanitizer** today (the app has zero `dangerouslySetInnerHTML`), and
`article_files` has only the dead `text_raw`/`text_html` columns that the
grounded-extraction plan is about to drop. This ADR decides how markdown is
produced, stored, consumed, and viewed — reusing ADR 0011's primitives rather
than building a parallel pipeline.

## Decision Drivers

- One source of truth: the markdown the LLM sees and the markdown the reviewer
  sees must be the *same string*, and must not drift from the blocks (the
  anchoring substrate).
- Free by default, pay only on opt-in: `MARKDOWN_TIER=free` (the `$0`
  block-projection tier, derived from blocks, no egress) is the default rendering
  tier — independent of `PARSER_BACKEND` (whose per-project setting defaults to
  `auto` per ADR 0011: LlamaParse cloud when a `llama_cloud` key is configured,
  the self-hosted Docling parser otherwise). The enriched tier is config-gated.
- Reuse, don't reinvent: ride ADR 0011's `DocumentParser`/`create_document_parser`
  factory, `PARSER_BACKEND` switch, per-project parser selection, provider
  doorway, and Phase-0 bake-off; reuse the block assembler's table serialization.
- Security: rendering parser/LLM markdown in the viewer is the app's **first
  raw-markup surface** — it must be sanitized.
- Correctness over a fidelity proxy: judge tiers by **structure** (TEDS /
  LLM-judge / section recall), never content cell-F1 — which in our bake-off
  ranked a flat dump *above* a structurally-correct grid and hid MarkItDown's
  empty section recall (figures under More Information).

## Considered Options

- Option A — MarkItDown (optionally with `llm_client`) as the markdown engine.
- Option B — A standalone markdown pipeline storing its own blob, parsed
  independently of the blocks.
- Option C — **Markdown as a projection of the block layer**: a free default
  rendered from blocks, an optional high-fidelity tier rendered from
  vision-enriched blocks.

## Decision Outcome

Chosen option: **Option C — markdown is a rendering of `article_text_blocks`,
never a competing source of truth for offsets/`bbox`.** This gives one artifact
contract (blocks own anchoring; markdown is a projection) and kills the
"two markdown generators drift" failure mode.

- **Free default tier (`$0`).** A single pure
  `render_blocks_to_markdown(blocks) -> str` (GFM tables, `#` headings from
  `heading` blocks, lists, reading order) lives beside `concat_page_text` in
  `app/infrastructure/parsing/base.py`. It is **stored** in a `content_markdown`
  column written atomically with the blocks (`content_version` increments on every
  rewrite, so drift is structurally impossible) — deterministic, no egress. The extraction block assembler (grounded-extraction
  plan) **calls this same function** to serialize table sections, so the prompt's
  tables and the viewer's tables are byte-identical (one table-serialization
  codepath). When Phase 0 locks a parser with good native markdown (Docling
  `export_to_markdown`, LlamaParse `markdown`), the service may use it as a merge
  aid when building blocks — but the string the viewer and prompt share is always
  the block projection, and blocks remain the offset/`bbox` source of truth.
- **Enriched tier (optional, config-gated).** The *same* renderer over
  blocks already improved by ADR 0011's region-scoped vision table pass
  (`VISION_TABLE_PASS`). Because it is non-deterministic and costs egress, it is
  **stored**: a new `article_files.markdown_enriched TEXT` plus a `markdown_tier`
  discriminator, added in a SEPARATE additive Alembic migration (revision id
  ≤ 32 chars), co-sequenced with but distinct from the migration that drops the
  dead `text_raw`/`text_html` (the dead columns are **not** repurposed —
  `text_html` implies HTML, not GFM). It reuses ADR 0011's
  `PARSER_BACKEND` + per-project parser selection verbatim — the enriched engine
  is whatever `PARSER_BACKEND` resolves to per project (**LlamaParse** `agentic`
  when a `llama_cloud` key is configured and the project has opted in, or the
  self-hosted Docling parser otherwise) — so the tier reads `PARSER_BACKEND` +
  ADR 0011's per-project selection, not a second engine switch.
- **Config.** `MARKDOWN_TIER = free | enriched` (default `free`). MarkItDown is
  **not** a tier (rationale in Context); its only high-fidelity route — Azure
  Document Intelligence — is a candidate ADR 0011 `PARSER_BACKEND`, not an "LLM
  tier."
- **Extraction input.** Blocks remain the **default** extraction input
  (section-aware, token-budgeted, `bbox`-anchored). Markdown is a supplementary
  input only if the bake-off shows it beats the assembler — we do not ship two
  competing extraction inputs by default.
- **Viewer.** The reader gains a sanitized **Markdown** rendering: the existing
  `ViewerMode = 'canvas' | 'reader'` keeps two values, but `reader` renders
  sanitized markdown (the flat per-block `<p>` dump is retired as a render
  target; blocks remain the `bbox`/offset anchor substrate). Mandatory deps:
  `react-markdown` + `remark-gfm` **and a sanitizer**. Sanitize the **stored**
  enriched tier server-side at write (`nh3`/`bleach`) so every consumer is
  covered, with `rehype-sanitize` (strict allowlist) at render as defense in
  depth. Parser/LLM markdown is **untrusted**: forbid `rehype-raw` without sanitization;
  deny `<script>`/`<iframe>`/`<object>`, event-handler attributes, and
  `javascript:`/`data:` URLs. Register `@tailwindcss/typography`. Markdown is
  fetched through a typed, BOLA-safe `GET /api/v1/article-files/{id}/markdown?tier=`
  (resolve `project_id` → `ensure_project_member()` first, `ApiResponse` + typed
  model, `apiClient` — no raw Storage URL, no `supabase.from`).
- **Highlight.** Evidence anchors persist `block_ids` (`block_index` values);
  the reader locates evidence by `(page, block_index)` first (`findBlockByIndex`),
  with a quote-substring fallback. Highlight in the markdown reader is therefore
  deterministic via persisted `(page, block_index)` anchors — canvas-only no
  longer applies to the markdown path.

### Consequences

- Good — one block-projection renderer feeds both the LLM prompt's tables and the
  viewer (no drift); the free tier is `$0`, self-hosted, no egress; reuses ADR
  0011's factory, per-project selection, bake-off, and the assembler.
- Good — ADR 0011 stays focused on the blocks/`bbox` artifact; this is a thin,
  referenced second artifact.
- Bad — the viewer markdown surface adds frontend deps (`react-markdown` +
  `remark-gfm` + a sanitizer) and the app's **first** raw-markup/XSS surface;
  sanitization + an XSS test are mandatory, not optional.
- Bad — the enriched tier adds a stored column, a cloud-egress path (opt-in),
  and non-determinism.
- Neutral — highlight in the markdown reader is deterministic via persisted
  `(page, block_index)` anchors with a quote-substring fallback (canvas-only
  no longer applies to the markdown path).

## Validation

- Tier fidelity is judged by **TEDS + an LLM-judge + section recall**, not
  content cell-F1 (which mis-ranked a flat dump above a correct grid in the
  8-paper bake-off; see `docs/superpowers/quality-runs/2026-06-19-parsing-bakeoff-pilot.md`).
  Add the free block-projection (`render_blocks_to_markdown` over base `fitz`
  blocks — not `pymupdf4llm`) to the Phase-0 bake-off slate; the enriched engine
  choice is gated on that same bake-off
  (likely the same engine emitting both blocks and markdown).
- Tests: `render_blocks_to_markdown` unit (deterministic GFM tables, headings,
  reading order); the assembler reuses it (one table-serialization codepath);
  a planted `<img onerror>` / `<script>` / `javascript:` link in markdown does
  **not** execute (frontend); the markdown endpoint returns 403 for a non-member
  (BOLA); axe over the markdown surface.

## Pros and Cons of the Options

### Option A — MarkItDown (± `llm_client`)

- Good — trivial to call; fast; one library for many formats.
- Bad — pdfminer text loses tables/headings (0.000 section recall in the
  bake-off); `llm_client` only captions/OCRs images, not structure; the only real
  fidelity path is paid Azure DI (cloud egress). Wrong engine for this goal.

### Option B — standalone markdown pipeline + blob

- Good — decoupled from blocks.
- Bad — a second copy that drifts from blocks; re-parses the PDF; two table
  renderings (prompt vs viewer) diverge.

### Option C — markdown as a projection of blocks

- Good — one source of truth; free tier is `$0`/derived; reuses ADR 0011 + the
  assembler; no drift between LLM input and viewer.
- Bad — pure block→markdown can merge complex cells less well than a parser's
  native markdown (mitigated: keep native markdown as an optional secondary).

## More Information

- Builds on **ADR 0011** (`docs/adr/0011-structured-pdf-parsing-at-ingest.md`):
  reuses its `DocumentParser` / `create_document_parser` factory, `PARSER_BACKEND`
  switch, per-project parser selection, provider doorway, and Phase-0 bake-off;
  the `article_text_blocks` substrate is its decision, this ADR only projects
  from it.
- Implementation plans:
  `docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-06-19-structured-pdf-parsing-at-ingest.md`
  (parser emits markdown as a co-product) and
  `docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-06-19-grounded-extraction-and-hitl-highlight.md`
  (renderer, storage, endpoint, viewer + sanitizer).
- Empirical basis: `docs/superpowers/quality-runs/2026-06-19-parsing-bakeoff-pilot.md`
  (the 8-paper PyMuPDF/Docling/MarkItDown run — the full bake-off scoreboard and
  the content-F1-mis-ranks-structure lesson).
- Library docs: PyMuPDF (`fitz`) base API (<https://pymupdf.readthedocs.io/en/latest/>)
  — the shipped free tier uses `render_blocks_to_markdown` over base `fitz` blocks,
  not `pymupdf4llm` (which was considered but not adopted); `pymupdf4llm.to_markdown`
  remains a forward-looking research reference only (not shipped).
  MarkItDown `llm_client` is image-only, `docintel_endpoint` = Azure Document
  Intelligence (<https://github.com/microsoft/markitdown>).
- Related: ADR 0011 (structured parsing), ADR 0012 (manager blind review),
  ADR 0007 (single API read path), ADR 0008 (typed response payloads).
