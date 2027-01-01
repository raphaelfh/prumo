---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Overview focus Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1208.

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** the Overview shows first what the person has to do, and each stage by one lead figure.
**Architecture:** the same `useProjectOverview` read and the same components under `frontend/components/overview/`; presentation only.
**Tech Stack:** React 19, Tailwind, shadcn, vitest.
**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-27-overview-focus-design.md`

## Global Constraints

- No backend, API type or token change. No new dependency.
- Copy only in `frontend/lib/copy/overview.ts`, English; delete keys that lose their last use.
- Personal and team figures: separate `role="group"` elements with today's accessible names; never summed.
- Colors: `info` for the panel tint and the bar, `warning` tint with `text-foreground` for the chip; color never alone.
- One filled button in the view. A viewer gets none.

## Review Focus

- A count of exactly 1 reads in the singular ("1 record needs a second look").
- A whole of 0 (nobody enrolled, no needed field, no included report): no bar, no NaN.
- `published` above `in_scope`, or a partial answer from an older API (`to_register` absent): the bar never passes 100%, no "undefined".
- A long project name wraps; it never pushes the page sideways at 390 px.
- `resolve_conflicts` when both phases have conflicts: the reason counts the phase the button opens.

### Task 1: The Overview

**Files:** Modify `frontend/components/overview/{OverviewTab,OverviewCards,OverviewPhaseGroups,OverviewNextAction}.tsx`, `frontend/lib/copy/overview.ts`, `frontend/pages/ProjectView.tsx` (pass `projectName`), `.agents/skills/frontend-ux/SKILL.md` (Label hierarchy: the Overview's heading and lead figure, one row). Test `frontend/components/overview/__tests__/*.test.tsx` and any e2e that reads the heading.

**Interfaces:** `OverviewTab({projectId, projectName, onOpenImport, onOpenAddArticle})`; `OverviewNextAction({data})`, which takes the whole read.

- [ ] Write the failing tests: each row of the spec's two tables, O1 to O5, and each Review Focus line. The test "has no link or button: the cards are read-only" becomes "each card title links to its section, and no card has a button".
- [ ] Run them: they fail.
- [ ] Implement; the skeleton follows the new shape.
- [ ] Run the overview, project view and layout tests, typecheck, lint, knip (both modes), and the copy and UI checks: all pass.
- [ ] Commit: `feat(overview): show first what the person has to do`.
