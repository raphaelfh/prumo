---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Search in blocks Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1223.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Planning > Search uses the whole width with the sidebar open or closed, in clearly separated blocks with a soft tint for PubMed's answer, and what only the report needs is one block that folds and explains itself.

**Architecture:** Browser only. Today's components are regrouped, not rewritten. `StrategyView` draws the strategy block and `ReportNotes`; `StrategyCheckPane` draws the result, key articles and records blocks. `ReportNotes` holds three `NoteRow`s, whose bodies stay mounted while hidden. The limits note of a text strategy stays owned by `TextStrategyEditor`, which draws it into its row through a portal.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md` 4.1.1. Approved by the owner on 2026-12-29 from a prototype, with three rulings: the notes block starts closed and opens when something is noted; PubMed's reading is behind a link; blocks on this screen only.

**Migration:** none. No API change.

## Global Constraints

- Every function and state of the screen stays. Only `StrategyView` with a strategy changes look; the start screen, the reader and Sources do not.
- Collapsed text is never lost: bodies use `hidden`, not a collapsible that unmounts, and the leave guard still asks.
- Warnings, skipped phrases, an outdated result and every failure stay in view, never behind a link.
- One filled primary button (Save to protocol). Copy in `frontend/lib/copy/`. Touch targets 44 px. Prose stays at `36em`; controls fill their block.
- The pane is one sticky scroller, measured from the size container of `ProtocolSearchView`; no other size container between them.

## Review Focus

1. Half a source or review is typed, the row or the block is folded: the text is there when it opens, the header says "Not finished", leaving asks.
2. The only source is removed, or a colleague's version without notes is taken: the block does not close under the person.
3. A review of an earlier query: the folded row says so.
4. A query that cannot be saved while the limits note is edited: the note keeps today's behaviour.
5. A viewer: no writing control, no empty rows, and Copy for review still there.

### Task 1: the report notes

- [x] `frontend/test/components/ReportNotes.test.tsx`: closed when nothing is noted and open when something is; the state of each row; Review Focus 1, 2, 3 and 5; "No limits used" writes the note; the note says that it does not limit the search.
- [x] `NoteRow.tsx`, `ReportNotes.tsx`; `ReusedSources`, `PeerReview` and the note of `TextStrategyEditor` become bodies of rows; copy.

### Task 2: blocks and widths

- [x] Tests: the reading is behind "See how PubMed read it" and the warnings are not; the titles; the columns.
- [x] `StrategyColumns`, `StrategyView`, `StrategyCheckPane`, `PubmedCheckResult`, `KnownArticles`, `PubmedRecords`, `ConceptList`, `LimitsSection`, `TotalBar`, `ProtocolState`, `PlanLine`, `ProtocolSearchView`.
- [x] The old tests and `search-planning.ui.e2e.ts` follow the new words.

### Task 3: looked at, then shipped

- [x] Gates, independent review, screens at 1440, 1280, 820 and 390 px, sidebar open and closed, light and dark.
- [ ] Dev, promotion, checks in production, status `shipped`.
