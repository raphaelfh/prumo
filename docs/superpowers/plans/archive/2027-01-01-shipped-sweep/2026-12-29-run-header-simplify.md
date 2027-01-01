---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Run header simplify Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1246.

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** the run header keeps every function and shows fewer things at once.
**Architecture:** presentation in `frontend/components/runs/header/`; two derived values in `useRunLifecycleScreen`; one role gate in `buildTransition`.
**Tech Stack:** React 19 (React Compiler), Tailwind v4 container queries, shadcn/Radix, vitest.
**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-29-run-header-simplify-design.md`

## Global Constraints

- No backend, API type, token or dependency change. English only.
- Copy only in `frontend/lib/copy/runs.ts`; delete keys that lose their last use.
- Breakpoints are the header container's: `@[40rem]/headerbar`, `@[64rem]/headerbar`, `@[80rem]/headerbar`.
- Blind review: nothing about divergence for a reviewer or viewer, gated on `role`, never on the data being empty.
- The test ids `run-stage-current`, `run-status-popover`, `run-status-divergent`, `kebab-attention` stay. `run-status-reviewers` goes.
- Delete what is replaced: the avatar button and its outside-pointer guard, the `Help` popover, `RunHeader.Help`, the empty-menu guard, stale comments.
- Color never alone: a warning-toned figure has words.

## Review Focus

- `ready` above the member count, or members not read yet: never "2/1 ready", never "0/0 ready".
- Role not known yet or failed: `useComparisonPermissions` reports `reviewer` in both cases, so the real screen must not trust it: no figure, no amber dot, no Finish flash for a manager or viewer.
- Reveal calls `refresh()`, which sets `loading` again with a known role: nothing in the header may blink.
- An empty or one-article worklist: no counter button, no "Go to article…".
- Closing the articles-only palette must not flash the full list; the next ⌘K shows everything.
- Closing Help or the palette, opened from the header, returns focus to the control that opened it ("More options" for a menu item), not to `<body>`.

### Task 1: Status chip

**Files:** Modify `frontend/components/runs/header/{stage.ts,RunStatus.tsx,RunHeaderContext.tsx,RunHeader.tsx}` (the cascade comment), `frontend/hooks/runs/useRunLifecycleScreen.ts`, `frontend/hooks/shared/useComparisonPermissions.ts`, `frontend/components/runs/RunScreenShell.tsx`, `frontend/lib/copy/runs.ts`. Test `frontend/components/runs/header/__tests__/{stage.test.ts,RunStatus.test.tsx}`, `frontend/test/RunScreenShell.test.tsx`, `frontend/test/useRunLifecycleScreen.test.tsx` (line 430 expects a ready count; mock `useProjectMembers` there), the hook's own test. The rename below also touches the typed fixtures in `__tests__/{_headerTestUtils,RunHeader.test,RunHeader.shell.test,PrimaryAction.test}.tsx` and `frontend/test/RunWorkspaceShell.test.tsx`.

**Interfaces:** in `stage.ts`: `type ChipFigure = {kind: 'required' | 'ready'; done: number; total: number} | {kind: 'toResolve'; count: number}` and `chipFigure(v: Pick<RunHeaderValue, 'stage' | 'role' | 'progress' | 'reviewers'>): ChipFigure | null`. `reviewers.divergent` is renamed `reviewers.unresolved`. New copy: `chipRequired: '{{done}} of {{total}}'`, `chipToResolve: '{{count}} to resolve'`; the visible ready text reuses `reviewersReadyHint`. `ComparisonPermissions` gains `roleKnown: boolean`: false until a read succeeds for these ids, kept true during `refresh()`, false after an error or when the ids change; the shell passes `role: permissions.roleKnown ? permissions.userRole : undefined`.

**Accessible name**, parts joined by ", " after "Run status: {{stage}}": required "21 of 33 required fields" (`statusRequiredFields`); ready "2 of 2 reviewers ready" (new `chipReadyLabel`), which then replaces the plain reviewers part; to resolve "4 to resolve"; the amber dot in extract "4 differ" (`reviewersDiffer`); reviewers "2 of 2 reviewers" (`reviewersOfExpected`).

- [x] Failing tests for `chipFigure`: every row of spec §2A and every "no figure" case, plus `role: undefined` and `readyTotal: 0`.
- [x] Failing hook tests: members not read gives no `ready`; ready 2 with 1 expected gives 2 of 2; `roleKnown` through first load, success, refresh, error and an id change.
- [x] Failing shell tests with the real permissions shape: first load and error show no figure and no dot.
- [x] Failing `RunStatus` tests: figure text and tone; classes that hide the reviewer's figure only from 40rem to 64rem and the others below 64rem; accessible name "Run status: Extraction, 21 of 33 required fields, 2 of 2 reviewers"; dots inside the chip from 80rem at 2+ reviewers and absent at 1; exactly one button; amber dot for manager and consensus, absent for reviewer, viewer and undefined role.
- [x] Failing `RunScreenShell` tests (consensus stage, one diverging coord): with a consensus decision on it there is no dot, no "differ" row and no figure; without it "1 to resolve".
- [x] Implement. In the hook: `unresolved` = divergent coords not in `resolvedCoordKeys` (`divergencesResolved` becomes `unresolved === 0`); `ready` / `readyTotal` are set only when `useProjectMembers(projectId)` has data, with `readyTotal = Math.max(expectedReviewerCount, ready)`. Pad `done` with U+2007 (written as an escape) to the width of `total`.
- [x] Update copy that the change makes wrong: `glossaryDiffer` says the fields are still unresolved.
- [x] Run the header, shell, workspace shell, lifecycle hook and both full-screen page tests, typecheck. Commit: `feat(runs): the status chip shows the figure that matters`.

### Task 2: Pager, menu, compare

**Files:** Modify `frontend/components/runs/header/{Worklist,Utility,Help,Menu,CompareToggle,CommandPalette,RunHeader}.tsx`, `frontend/components/runs/RunScreenShell.tsx`, `frontend/lib/copy/runs.ts`, `frontend/e2e/flows/extraction-review-workspace.ui.e2e.ts` (help: open "More options", then the "Help and shortcuts" item), `frontend/e2e/flows/qa-consensus-ai-trace.e2e.ts` (the vacuous "Toggle comparison mode" name becomes "Compare", `exact: true`), `frontend/lib/runs/shortcuts.ts` (comment names `RunHeader.Help`). Test `__tests__/{Worklist,Utility,Help,Toggles}.test.tsx`, `frontend/test/RunScreenShell.test.tsx`.

**Interfaces:** `WorklistProps` gains `onChoose: () => void`. `CommandPaletteProps` gains `placeholder?: string`; articles-only is `actions={[]}`. New copy: `worklistChoose: 'Go to article, {{n}} of {{m}}'`, `worklistCounter: '{{n}} of {{m}}'`, `searchArticles: 'Search articles…'`. The menu item reuses `commandGoToArticle`.

- [x] Failing tests: the counter is a button named "Go to article, 2 of 3" with `aria-haspopup="dialog"`, calls `onChoose`, and the `<nav>` name and live region are unchanged; in the shell it opens a palette with the articles and no "Actions" group, and ⌘K after closing shows both groups; an open article outside a list of two or more has no pager and "More options" has "Go to article…"; with the pager present that item is absent.
- [x] Failing tests: help is never inline, is a menu item at 1200 and 400, opens the dialog with every shortcut and the kind-aware glossary; the bell is inline at 1200 and in the menu at 400; order wide `[business, help]`, narrow `[business, notifications, source panel, help]` with a separator only between business items and the rest; "Go to article…" comes right after that separator; focus after closing help, or the palette opened from the counter or from "Go to article…", is back on the control that opened it; ⌘K keeps today's behaviour.
- [x] Failing tests: Compare at 1200 shows the word; at 900 it is an `IconButton` named "Compare" with the same `aria-pressed`.
- [x] Implement. `CompareToggle` uses `useHeaderCompact(1024)`: a container query cannot reach a portaled tooltip. Keep the palette's open flag and its scope in separate state, so closing does not change its content.
- [x] Run the header, shell and page tests, typecheck, lint, knip in both modes, `scripts/fitness/check_copy_keys.py`, `scripts/fitness/check_ui_primitives.py`. Commit: `feat(runs): choose an article from the counter, help in the menu`.

### Task 3: Nothing the server refuses

**Files:** Modify `frontend/lib/runs/buildTransition.ts`, `frontend/hooks/runs/useRunLifecycleScreen.ts`, `frontend/components/runs/HITLStatusBadges.tsx`, `frontend/components/runs/RunScreenShell.tsx`, `frontend/lib/copy/runs.ts`. Test `frontend/test/buildTransition.test.ts`, `frontend/test/RunScreenShell.test.tsx`.

**Interfaces:** `BuildTransitionArgs` gains `canReview: boolean`; extract without it returns `null` (an arbitrator always has it). The hook passes false for a known viewer and until the first read settles; after a failed read it stays true, so a reviewer can still finish and the server decides. `reopen.canReopen` also requires it. `HITLPublishedBanner` keeps `finalized` for the badge and notice and gains `canReopen: boolean` for the button. New copy: `publishedReadOnlyNoticeViewer: 'Published values — read-only.'`, `stageExplainFinalizedViewer: 'Published values, read-only.'` (the popover's text for a viewer).

- [x] Failing tests: viewer in extract gets no primary action, for both kinds; nobody gets one before the first permissions read settles, and a reviewer keeps it after a failed read; viewer on a finalized run sees the Published badge and the viewer notice, and no Reopen in banner, menu or palette; reviewer, manager and consensus keep them all.
- [x] Implement; the banner's `finalized` must no longer come from `canReopen`, but keep the case of a finalized run found by the separate lookup (`!runId && finalizedRunId`).
- [x] Run the same tests as Task 2. Commit: `fix(runs): a viewer sees no button the server refuses`.

### Task 4: Look at it

- [x] `/design-review` of the header for reviewer, manager and consensus at 1240, 900, 700 and 375 px, light and dark: no overflow, no overlap, no text cut. The screenshots go to the owner before the PR is armed.
