---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Search start screen Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1213.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Planning > Search without a strategy starts from what the protocol already says, and the PRISMA diagram stops counting files without a named source as databases.

**Architecture:** Browser only. `StrategyStart` owns the whole state without a strategy (protocol text, parts of the question, other ways, the box that checks a query). The text editor then always has a document. `ProtocolState` keeps the comparison and speaks at the start only when the read failed.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md` 4.1, amended here. Approved by the owner on 2026-12-28 from a prototype (1A, 2B, 3A).

**Migration:** none. No API change.

## Global Constraints

- Every function of the old start screen stays, except the comparison line, which has nothing to compare there.
- A text that came from the protocol is neither saved nor sent to PubMed before **Use this query**.
- One filled primary button on the screen. Copy in `frontend/lib/copy/`. `Button` by size and variant only. Touch targets 44 px.
- A viewer sees no control that writes.

## Review Focus

1. A colleague saves a strategy while a query is typed in the box: the typed text stays, and using it is a conflict.
2. The protocol read fails or is slow: the start still works, and the main button does not change under the pointer.
3. Start over, then use the protocol's strategy: it asks first, and the known articles stay as it says.
4. None of the parts ticked, or only parts that are not suggested.
5. A question typed and not saved, by a manager and by a reviewer.

### Task 1: PRISMA line

- [x] `flow.test.ts`: once a search is logged, RIS and Zotero records without one are the line "Source not recorded: 3" before the groups, not under Databases; the text alternative says the same; the total is unchanged; without any logged search nothing changes.
- [x] `frontend/lib/reporting/flow.ts`, copy `sourceNotRecorded`; `docs/reference/search-log.md`.

### Task 2: the ticked parts become the concepts

- [x] `strategyDocument.test.ts`: `newBlocksStrategy(chosen)` makes one concept per proposal it is given, and one to name when given none.

### Task 3: the start screen

- [x] `frontend/test/components/StrategyStart.test.tsx`: each state (typed, saved, question, no question, unsaved question, viewer, conflict, after Start over, read failed, read under way), the ticks, the box and its Back, the unsaved seed.
- [x] `StrategyStart.tsx`, `CheckQuery.tsx`, `StartParts.tsx`, `DropTextDialog.tsx`, `StrategyReader.tsx`; `ClampedText` shared with the idea of the protocol draft; `StrategyView`, `TextStrategyEditor` (always a document), `ProtocolState`, `ProtocolSearchView`, `PlanLine`.
- [x] The old tests follow the new words; the e2e flows too.

### Task 4: looked at, then shipped

- [x] Gates, independent review, screens at 1440 and 390 px in light and dark.
- [x] Dev (#1213, #1215), promotion (#1216), checks in production, status `shipped`.
