---
status: stable
last_reviewed: 2026-12-18
owner: '@raphaelfh'
---

# Competitive Benchmark: Puraite vs. prumo

> A dated comparison (December 18, 2026), not the state of prumo. What is open is in
> the [roadmap](../ROADMAP.md).

The [adversarial UX review](./puraite-ux-review.md) records the verified Protocol routing regression and proposes the first UX package around existing project tasks. The backlog below tracks competitive breadth.

> **Sources analyzed:**
>
> - Full product walkthrough video (["Puraite Demo"](https://www.youtube.com/watch?v=z2iyeEX4k3w), 10m14s, recorded/published **`2026-09-23`**, `@TeamPuraite`): full English transcript plus visual inspection of 1080p keyframes spanning `00:00`–`10:03`.
> - Marketing site (captured **`2026-12`**): [`/product`](https://puraite.com/product), [`/methodology`](https://puraite.com/methodology), [`/mcp-beta`](https://puraite.com/mcp-beta), [`/pricing`](https://puraite.com/pricing), [`/compare`](https://puraite.com/compare).
> - PROSPERO's [registration form](https://www.crd.york.ac.uk/PROSPERO/documents/PROSPERO%20registration%20form.pdf) and [current registration guidance](https://www.crd.york.ac.uk/PROSPERO/helpdocs/register.html).
> - **prumo** codebase (`frontend/`, `backend/`, `docs/adr/`, `docs/superpowers/`).
> - **Review:** independently audited by a fact-checker (against repo code, transcript, site text, and screenshots) and a product/UX strategist (against the constitution, design system, and specs).

**3-month staleness caveat:** the demo video was recorded on **`2026-09-23`** (visible on the presenter's macOS clock) while the website was captured in **`2026-12`**. Fixes or features (such as GRADE or PRISMA count fixes) may have shipped in between. **Do not cite demo bugs in external comparisons** without re-verifying against live `app.puraite.com`.

## 1. Executive summary and positioning thesis

**Puraite** (Puraite GmbH, Bielefeld, Germany; EU-funded) is the closest direct competitor to prumo's value proposition: an end-to-end systematic review platform with explainable AI, an MCP server (closed beta), and positioning across pharma, medtech (EU MDR), CROs, HTA bodies, and academia.

**Core takeaway from the full video (10m14s):** Puraite is broad on the surface and uneven in execution (as of September 2026); prumo is narrower and structurally much stronger.

**Primary competitive threat — and how prumo wins:**
Puraite offers a **free, unlimited-time Academic plan** with unlimited reviews and a **monthly AI allowance** (about 18,000 TA screening records, 9,000 full texts, **or** 2,200 extractions per month per organization — *each counted on its own*; a 5k/500/50 review uses roughly one third of the quota; exhausting the quota gracefully pauses running AI batches without losing decisions while manual work continues; inactive orgs are archived; `Academic Pro` is listed as upcoming).

Generic differentiation ("reliability + BYOK") does not explain why a PhD student would pay per-token API fees when Puraite gives AI away for free. prumo's concrete thesis rests on three pillars:

1. **Switch-mid-review wedge (`Extraction only`):** let academics screen for free in Puraite or Rayyan and capture them at **Data Extraction + Quality Assessment**, where prumo leads decisively (verbatim-verified PDF grounding, table-cell/figure anchors, hierarchical repeating entries).
2. **MCP as a zero-maintenance substitute (and "free" BYOK path):** rather than building 12 database connectors, a search-strategy builder, a PROSPERO helper, and an embedded R hub, prumo already ships a **remote MCP server (19 tools, PAT + OAuth)**. Researchers already paying for Claude Pro or ChatGPT Plus can drive prumo over MCP to prepare searches/protocols and pull clean exports into R (`metafor`/`metamisc`) without separate API token spend for setup or synthesis.
3. **AGPL-3.0 dual-licensing and self-hosted/regulated VPC:** hospitals, pharma, HTA bodies, and grant-funded labs (LGPD/HIPAA/EU MDR) where PDFs cannot leave institutional infrastructure or that refuse proprietary lock-in.

**Scope decision (`2026-12-17`):** prumo stays focused on **prediction, diagnostic, and ML-in-health reviews** for now; general RCT parity and additional review types remain on the [future roadmap](../ROADMAP.md).

## 2. Site (Dec 2026) vs. app in video (Sep 2026)

| Claim / label | Observed in video (`app.puraite.com`, `2026-09-23`) | Timestamp |
| --- | --- | --- |
| "6 phases" (`/product`) | **7 phases** in the sidebar (marketing condenses `Linking` between Screening and Extraction); nested-scroll accordion clips phases 6–7. | `00:00`, `02:39` |
| Source-document highlight in extraction | Edit modal renders **raw parsed text/markdown with unrendered LaTeX** (`Roh$^{a,b}$`). It **does** highlight the matched snippet in yellow (`Page 1, Title`), but is **not a PDF viewer** and has no button to jump to the PDF page. | `08:06`, `08:09` |
| AI screening reliability | Prominent yellow banner reads ***"AI screening did not finish"*** (`13 included · 133 excluded · 62 incomplete`). Row 1 shows `Consensus: Excluded` with `AI Decision: Excluded (95%)` and **`Reviews: 0`** (AI unilaterally set consensus without human votes). | `05:57`, `06:06` |
| PRISMA 2020 + `PRISMA-trAIce` | `PRISMA-trAIce` toggle exists but is **never turned on**. Diagram shows an **arithmetic bug**: `17` sought minus `7` not retrieved equals **`24` assessed** (the Dec 2026 site mockup shows `74 - 3 = 71` correctly); exclusion reasons leak raw `snake_case` (`wrong_publication_type`). | `09:12` |
| GRADE and Summary of Findings | Sidebar reads `Synthesis & Grading`, yet contains only one child (`Synthesis Hub`). **No GRADE UI** appears in the video. | `08:39` |
| R meta-analysis with forest plots | All four workstreams show `Data missing` (the founder notes numerical data had not been extracted for `All-cause mortality`). **No live R execution or plot was demonstrated.** | `08:39`–`09:00` |
| Risk of Bias ("from JBI to Cochrane") | Dropdown lists **10 visible tools** under `Cochrane / Standard` **plus a scroll chevron** (more below the fold), contradicting the `9 tools enabled` summary. **RoB 1 exposes only 4 of 7 domains** (missing blinding and incomplete outcome data). Author parsing bug: `P et al. 2021` plus duplicated author list. `Summary Table`, `Traffic Light`, and `AI Prefill` were not opened. | `08:21`, `08:30` |
| Consistent counts | **Card-vs-row mismatch on the same Home page:** `15` vs `17` (depression), **`190` vs `205` (ERAS)**, and `423` vs `525` (`QA-05-SLR`, where `100%` is *TEAM PROGRESS* TA while FT is `3%`, though the card omits FT). In TA: Dashboard shows `0 / 208` while `My Queue` shows `10 / 200` (`200` may be a queue cap) and Home shows `74%`. | `00:00`, `05:30`, `05:33`, `06:24` |
| AI-generated protocol draft | Generated prose concatenates labels without punctuation (`"arthroplasty BMI as reported"`, `"(ERAS) protocol The intervention is..."`). `Criteria Board` truncates cards at ~25 chars (unreadable). | `02:39`, `03:15` |
| Automated study linking | Good structure (`NCT`/`DRKS`, `missing primary`), but mixes an unrelated study (Wilkinson 2009 inside `DRKS00013769`) and lists all 122 publications without filtering to included studies. | `07:03`, `07:09` |
| `Reporting & Maintenance` | Sidebar lists `Reporting Hub`, `PRISMA Checklist`, `Auto Summaries`, `Narrative Synthesis`, and `Manuscript Draft` — **none opened**. Living review is not shown. | `09:12` |
| MCP Server | **Closed beta (waitlist)**. Notable policy split: **MCP bans agents from screening, extracting, or assessing RoB** (*"prepares and reports"*), even though the in-app workflow allows `AI only`; warns that full texts go to the assistant's provider. | `/mcp-beta` |

## 3. Feature comparison: Puraite vs. prumo (implemented in repo)

| Dimension | Puraite (`app.puraite.com` / site) | prumo (current codebase) | Advantage |
| --- | --- | --- | --- |
| **Navigation / IA** | 7 accordion phases (~30 sub-items), project switcher in sidebar, `Next step` footer banners. | Flat rail (`Project`: Overview `comingSoon`, Protocol, Configuration; `Review`: Articles, Screening, Extraction, QA, PRISMA). `G S` opens the project switcher. The Protocol entry currently trips a tab routing bug. | **prumo** (compact navigation) / **Puraite** (workflow guidance) |
| **Project hub / overview** | `Your work` + `Needs attention` + inline conflict badges + dual TA/FT bars (count bugs in video). | Simple list (search, sort, archived); **Overview = `comingSoon`**. | **Puraite** |
| **Protocol** | Dedicated Phase 1: rich-text editor (`v1`), comments, `Criteria Board`, `Live-edit` with diff, `.pdf`/`.docx`/`.xlsx`/`.txt` import, PROSPERO/OSF/PRISMA-P registration. | Dedicated sidebar tab with six sections, PROSPERO registration fields, manager-gated editing, optimistic concurrency, Markdown copy/export. Protocol data remains split between project details and AI context writes. | **Puraite** (rich editing/import) / **prumo** (structured review context and traceable writes) |
| **Onboarding** | `Quick Evidence` / `Guided Review` / `Full setup` + `Extraction only` + per-page interactive tours (`g t`). | Dialog asks only name + description; no wizard or tour. | **Puraite** |
| **Search & import** | Video: **12 direct sources** (PubMed with ATM preview, OpenAlex, Semantic Scholar, ClinicalTrials.gov, `medRxiv`, `bioRxiv`, Europe PMC, DOAJ, FDA FAERS, FDA MAUDE, HTA Databases, EFSA; 10k/import cap; Dec 2026 site lists "8", grouping `medRxiv`/`bioRxiv` and omitting HTA/EFSA); 9 file formats (`.ris`/`.nbib`/`.bib`/`.ciw`/`.csv`/`.tsv`/`.xlsx`/`.xls`/`.txt`, max 100 MiB); citation chase; query builder + Embase/CENTRAL translation + PRISMA-S. | PubMed **by PMID only** (no `esearch`), Zotero sync, RIS (1-by-1 via PostgREST — violates ADR-0007), manual entry. **PubMed lives in Screening; RIS/Zotero in Articles**. | **Puraite** (native gap; mitigated via MCP) |
| **Deduplication** | Fuzzy (% match), `Auto-resolve exact`, "100% from single import batch" banner, 3 actions (`Keep` / `Combine` / `Not dup`), action history. | Certain copies removed by rule after every import ([ADR-0029](../adr/0029-duplicates-removed-by-rule.md)); `exact`/`possible` pairs for a person, similar titles included, each ruled on its own, side-by-side compare, Undo, keep-rank (`keep_rank`). | **Tie** |
| **PDF retrieval** | Open access retrieval and multi-record upload advertised in the [FAQ](https://puraite.com/faq). The demo shows 7 of 15 retrieved from one workspace and opens a bulk matching dialog. | Manual attachment or Zotero import. Multiple files can be attached to one article in a single dialog. Cross-article batch assignment and OA retrieval remain open. | **Puraite** |
| **Screening (TA & FT)** | TA + FT, pilot (`N`/`%`, seed, kappa warning), `Batch table` with post-reload undo, keyword highlight in PDF, 5 AI modes (off to AI-only), optional blinding with audited banner. | TA + FT, one person or two per phase, **always blind** while two decide (RLS deny-all), arbitration, keys (`E`/`M`/`I`), Undo, likely relevant first by the person's own answers, key terms underlined in title and abstract. **AI match** (off by default, TA only): a rating and a verdict per criterion with checked quotes, shown after the person's answer ([ADR-0032](../adr/0032-ai-takes-part-in-screening.md)). No AI at FT, no AI-only mode, no separate pilot. | **Puraite** (features) / **prumo** (rigor/blinding) |
| **Study linking** | Trial/study-to-publication links (`NCT`/`DRKS`), `missing primary`, roles (`primary`/`secondary`). | Not implemented. | **Puraite** |
| **Extraction & templates** | Simple form builder + 3 templates (RCT/DTA/Obs) + Excel import; `Panel`/`Table`/`Matrix` (only Table populated in video). | Spreadsheet-style `TemplateGrid`, draft/publish, diff, linter, portable JSON, **`CHARMS` and `CHARMS-MM`** (`CHARMS + Multimodal (ML prediction)`), **hierarchical repeating entries (trees)**, 6 field types + **typed `absent_reason`** ([ADR-0016](../adr/0016-typed-absent-reason-marker.md)). | **prumo** (decisive) |
| **Extraction grounding & AI** | Yellow highlight on raw text with LaTeX in modal (no PDF viewer); 0–100% human confidence slider. | **Verbatim-verified quotes + entailment judge**, `(page, block_index)` anchors, **native table-cell + figure-region citations**, `verified` mode (2nd pass), virtualized PDF viewer, `GenerationDetailsDialog`. | **prumo** (decisive) |
| **Extraction / QA workflow** | `AI Ordering` (`AI first` / `Human first` / `Manual only`) + blinding + manual batch unblinding. | `extract` → `consensus` → `published`, completeness gate, manager blind review ([ADR-0012](../adr/0012-manager-blind-review-and-reveal.md)), 5 append-only tables. No explicit `Human first` toggle. | **prumo** (engine) / **Puraite** (`Human first` UX) |
| **Quality assessment / RoB** | 10+ tools (RoB 1/2, ROBINS-I/E, QUADAS-2/C, plus scroll), per-study assignment, `Summary Table` / `Traffic Light` / SVG (RoB 1 showed 4/7 domains in video). | **`PROBAST`, `PROBAST+AI`, `QUADAS-2`, `custom`** + derived domain judgments. **No RoB 2, ROBINS-I, NOS, or JBI**. | **Puraite** (general catalogue) / **prumo** (prediction/diagnostic) |
| **PRISMA & export** | Visual 2020 diagram + `PRISMA-trAIce` toggle + SVG/PNG/XLSX/PPTX/DOCX (math bug in video). | **Tabular counts only** (blind-safe, exact). Export: Articles (`csv`/`ris`/`rdf`), Extraction (`.xlsx`, 3 shapes + `anonymize_reviewer_names` + `include_ai_metadata`). | **Puraite** (visual/formats) / **prumo** (integrity) |
| **Synthesis & GRADE** | `Synthesis Hub` (R 4.4+ script export) — no live run shown; GRADE on site only. | Not implemented. | **Puraite** (direction) |
| **Audit trail UI** | Exportable (CSV/JSON/PDF), immutable log; attribution `"Ana Silva via Claude (Agent Connection #12)"`. | Fully append-only backend tables (`agent_actions`, `ai_usage_ledger`, workflow tables), **no unified UI**. | **Puraite** (UI) / **prumo** (data ready) |
| **MCP / agents** | **Closed beta (waitlist)**. | **Implemented** (`/mcp`, PAT + OAuth, **19 tools**, MCP Apps HTML views, `AI run grant`). Missing screening/dedup tools. | **prumo** |
| **License / pricing / AI** | Proprietary; **free Academic** with monthly AI quota; commercial on request. | **AGPL-3.0**, BYOK (`anthropic`/`google`/`openai`/Ollama Cloud/custom OpenAI-compatible; self-hosted local inference stays undocumented per [ROADMAP.md](../ROADMAP.md)), self-hostable. | **Clear trade-off** |

*Other notable Puraite settings observed in `01:39`:* `AI model pins` (reproducibility), `Mini-extractions`, `PICO sets` (multiple PICOs per project), and `Shared reviewer pool` (plus leaked rollout copy `"Today's behavior."`).

## 4. Prioritized backlog (aligned with repo specs)

### P0 — Do first (core + adoption wedge)

1. **AI match at full text**, with pages. At title and abstract it is built ([screening architecture](./screening-architecture.md)): advisory, off by default, shown after the person's answer.
2. **Finish `Project Protocol` navigation** — the working tree has six sections, structured PROSPERO fields, copy/export and manager-gated editing. The sidebar and Eligibility links currently resolve to Articles because the project provider rejects the tab.
3. **Reduce full-text attachment effort**. Expose the existing missing-PDF filter and attach action. Test cross-article batch matching and partial recovery when repeated uploads are a demonstrated bottleneck.
4. **Visual PRISMA 2020 diagram**. Start from the current table and its underlying counts. Verify complete-flow semantics and distinguish reports from studies before offering publication export.
5. **Help users resume work**. Try direct caller-scoped actions in existing screens before adding a project Overview or hub summary. Test a summary separately for managers who coordinate multiple stages. Use authorized queue reads for personal work.
6. **`Extraction only` ("switch mid-review") entry** — start a project with studies screened externally (marked as *screened externally* in PRISMA); the primary GTM wedge against Puraite's free Academic tier.

### P1 — Next wave (depth and ecosystem)

1. **Improve import provenance and recovery**. The first UX package brings existing PMID, RIS, and Zotero imports together in Articles. Migrate `RISImportDialog.tsx` off per-row PostgREST inserts (Constitution §VI / ADR-0007), consider `.nbib` and `.bib`, and preserve partial and missing dates explicitly.
2. **MCP tools for screening and deduplication** (preserving blinding) — widens prumo's biggest advantage and supports external assistant workflows.
3. **`PRISMA-trAIce` toggle + DOCX/PPTX export**. Note `PRISMA-trAIce` is proposed, not endorsed. The Methods draft already counts what the AI read and the answers given before and after seeing it.
4. **Explicit `AI Ordering` (`Human first` anti-anchoring)** in Extraction/QA — distinct from peer-blinding (ADR-0012 covers manager peer-blinding, not AI anchoring).
5. **Live-edit criteria / protocol revision diff and re-screen flagging** — builds on existing `protocol_revision` (`models/project.py`).
6. **Audit trail / activity log UI + CSV/JSON export** — surface existing append-only tables and `agent_actions` with human-readable attribution (`"Ana Silva via Claude"`).
7. **Deduplication polish** — "100% of duplicates came from a single import batch" revert banner, and `Combine into one`.
8. **Keyword highlighting in the PDF viewer** (title and abstract have key terms).
9. **Protocol import (`.pdf`/`.docx`/`.txt`) and extraction spreadsheet import (`.xlsx`)** plus `AI model pins` and graceful batch pause on quota failure.

### Deepening the active moat (prediction / diagnostic / ML-in-health)

- `TRIPOD+AI`, `QUADAS-C`, `PROBAST+AI` `Summary Table` and `Traffic Light` SVG exports.
- Multi-model-per-paper extraction UX and **model/dataset linking** (linking papers evaluating the same model or cohort such as MIMIC-IV).

### Deferred to future roadmap (general RCT / other review types)

Tracked as a future-cycle item in [ROADMAP.md](../ROADMAP.md): `RoB 2`, `ROBINS-I`, `NOS`, `JBI` (full domain coverage + per-study assignment), `NCT`/`DRKS` trial linking, `Clinical Toolbox` (median+IQR to mean+SD), `GRADE` and embedded R synthesis, direct search across 12+ databases with query builder, and direct OSF/PRISMA-P registration integrations.

## 5. Anti-patterns not to copy

| Puraite pattern | Why to avoid in prumo |
| --- | --- |
| **`Batch table` with post-reload `undo` in team screening** | The team workflow protects submitted votes and lets an eligible arbitrator reopen. The current [review service](../../backend/app/services/screening_review_service.py) permits a scoped correction for solo reviewers before arbitration. |
| **`AI only` mode that decides without a measure** | prumo offers `AI only` at title/abstract alone, after a check with records drawn at random, once a named manager accepts its result, and with a warning ([ADR-0033](../adr/0033-ai-only-after-a-random-check.md)). Its decisions read "AI" and are counted apart. |
| **`Full reviewer` mode (AI vote = human)** | **Against Constitution §IX** ([ADR-0032](../adr/0032-ai-takes-part-in-screening.md)): an AI result is never shown as a person's answer. |
| **7-phase accordion sidebar (~30 sub-items) with nested scroll** | Breaks prumo's flat Linear/Plane design system (`h-7`, low chrome) and hides phases 6–7. |
| **0–100% human confidence slider on verified extractions** | Methodological noise; prefer binary verified/uncertain plus typed `absent_reason`. |
| **Truncated Kanban `Criteria Board` (~25 chars) + 3 redundant views** | Unreadable for clinical criteria; a compact structured list is clearer. |
| **User-selectable unblinding in screening** | The demo displays an explicitly unblinded project. Preserve prumo's existing blind read contract across navigation and reporting. |
| **Incomplete RoB (4/7 domains) or unverified surfaces** | Erodes reviewer and assessor trust; ship less, 100% sound. |
| **Persistent route-crossing toasts covering primary actions** | In the demo (`09:48`), the "Tour closed" toast covers `Exclude`/`Unclear` buttons. |
| **Unconditional redirect into one workflow** | A generic project link currently lands in Articles. Offer a direct Screening link when the task is to resume triage. |

## 6. `Project Protocol` in the sidebar

The working tree adds six sections to the Protocol component: Overview, Eligibility, Searches, Methods, Timeline, and Team & admin. PICOTS, eligibility criteria, and study design are saved by the protocol page through `PATCH /protocol`. Registration-only metadata persists through `PATCH /details` as JSONB. Both paths retain optimistic concurrency (`409 STALE_VALUE`). The component provides a read-only view for non-managers. The app still needs the [routing correction](./puraite-ux-review.md#1-restore-protocol-routing-through-the-real-app-shell) to reach it.

The protocol covers PROSPERO's registration form fields, including the review team/contact, searches and restrictions, outcomes and effect measures, methods, stage/status, funding, registration details, and final publication fields. Copy/export produces a Markdown draft for manual entry; it does not submit to PROSPERO. Remaining product gaps versus Puraite are live-edit diffs/history and protocol document import.

## 7. Market trends noted (2026)

1. **`PRISMA-trAIce`** *(proposed)*: AI-vs-human transparency inside PRISMA flow diagrams.
2. **`RAISE v4` (draft `2026-09-25`)**: international guidance for responsible AI in evidence synthesis.
3. **`PRISMA-S`**: structured, reproducible search-strategy logging per database and platform.
4. **Governed MCP**: connecting Claude/ChatGPT/Gemini for setup, import, and reporting with per-connection audit attribution (`"via Claude"`), daily caps, and preserved blinding — keeping review decisions human-owned.
5. **Modularity (*switch mid-review*)**: entering at data extraction with studies screened externally.
