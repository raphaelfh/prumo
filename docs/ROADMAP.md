---
status: stable
last_reviewed: 2027-01-02
owner: '@raphaelfh'
---

# Roadmap

The day-to-day roadmap with status, priority, owner and target dates lives on
the GitHub Project: **<https://github.com/raphaelfh/prumo/projects>**

This file holds only what is open at the top level, and what was left out on
purpose. What shipped is in `git log`, and its designs are in
[`docs/superpowers/specs/archive/`](superpowers/specs/archive/).

## Open

### Reliability and quality

- **Multi-reviewer reliability** — close the open bugs around inviting reviewers, concurrent assessment, and final-reviewer assignment.
- **Quality of extracted data** — refine the extraction prompts. Structured parsing, anchored citations and the highlight in the PDF shipped ([ADR 0011](adr/0011-structured-pdf-parsing-at-ingest.md), [ADR 0013](adr/0013-dual-tier-markdown-representation.md)).
- **Bring-your-own-key** — the provider registry and the personal and project connections shipped; an audit trail and per-user limits remain.
- **Parse provenance and a memory guard for Docling** — [design](superpowers/specs/2026-10-18-parse-provenance-docling-memory-guard-design.md), approved.
- **Article list beyond 1,000 records** — the paged read and the typed article endpoints; [design](superpowers/specs/2026-10-24-server-driven-article-list-design.md).

### Review workflow

- **AI at full text** in screening — the last slice of the [screening design](superpowers/specs/2026-12-24-screening-rethink-design.md), with the list and record screens of the [list design](superpowers/specs/2026-12-29-screening-list-design.md).
- **Search: `translate` and `handover`** — the strategy written for other databases (waits for testers with access to the paid ones), and the handover to screening; [design](superpowers/specs/2026-12-24-search-module-design.md).
- **Engine choice when the AI is started, with its cost (§5.1), and "Probe with another model" (§7)** — [template configuration design](superpowers/specs/2026-08-05-template-config-ux-redesign-design.md).
- **Layout standard, PRs 5 to 8** — the screens outside screening; [design](superpowers/specs/2026-12-24-layout-standard-design.md).
- **Pinned and last-opened projects** in the projects hub — §7 of the [design](superpowers/specs/2026-09-07-projects-hub-shell-design.md).

### Engineering

- **Test infrastructure, phase 3** — isolated databases and parallel backend tests on a local machine; [kickoff brief](superpowers/specs/2026-05-24-test-infra-phase3-kickoff.md).
- **Leftovers that need a look at production first** (constitution §X):
  the tables `article_highlights`, `article_boxes` and `article_annotations`, which no code reads (count the rows, then drop them);
  the request fields `options` and `autoAdvanceToReview` and the `pdf_text` filter, which a stored extraction attempt may still carry;
  `ProtocolDraftState.asks`, read only by a page opened before 2027-01-02.
- **Supabase advisor backlog** — [plan](superpowers/plans/2026-07-01-supabase-advisor-backfill.md).

## Designed but never built

Parts of archived designs that no open work covers. None is scheduled; take the
design from the archive if one is wanted.

- Derived domain judgments for PROBAST and QUADAS-2, as PROBAST+AI has (§11 of the [PROBAST+AI design](superpowers/specs/archive/2027-01-01-shipped-sweep/2026-08-22-probast-ai-derived-domain-judgments-design.md)).
- A rule for when to stop screening.

## Left out on purpose

Recorded so they are not mistaken for omissions. None is scheduled.

- **General RCT reviews and further instruments** — prumo is for prediction, diagnostic and ML-in-health reviews (`CHARMS`, `CHARMS + Multimodal`, `PROBAST`, `PROBAST+AI`, `QUADAS-2`). RoB 2, ROBINS-I, NOS and JBI, with an instrument chosen per study, wait for that decision.
- **GRADE certainty assessment.**
- **Embedded R or any in-app estimate** — prumo maps analysis roles, previews and exports.
- **Running searches in other databases** — PubMed and ClinicalTrials.gov are searched in prumo; the others are searched outside and logged with their files.
- **Open Access retrieval** — fetching full texts automatically needs a source policy first.
- **Protocol document import** — a pasted text is read; a file is not.
- **Direct registration with OSF or as PRISMA-P.**
- **Trial-registry (NCT/DRKS) auto-linking.**
- **Quick-evidence and standalone statistics entry modes.**
- **PRISMA-trAIce toggle, and DOCX or PPTX export** beyond the protocol's Word file.
- **MCP tools for screening and deduplication.**
