---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Run header: the same functions, fewer things at once — design

> **Archived: historical record, not the current state.** Shipped in #1246.

> **Status:** Approved 2026-12-29 (owner, on the drawing) · ceiling dev.
> Applies to the header both run screens share
> (`frontend/components/runs/header/`, mounted by `RunScreenShell`).

Marks: **[owner]** the owner decided it; **[call]** the author's decision.

## 1. Intent

The extraction header is dense, and an earlier redraw was rejected because it
lost functions **[owner]**. This one removes no function: it shows the one
figure that matters to the person, and gives each function one place.

Non-goals: stage semantics (ADR 0015, 0017, 0018), the left side of the bar
(back, title, save), the AI menu, the source panel toggle, the form.
No backend, API type, token or dependency change.

## 2. Behaviour

**A. The status chip carries one figure [owner].**

| Who | Stage | Figure | Visible |
| --- | --- | --- | --- |
| reviewer | extract, with required fields | "21 of 33" | below 40rem, and from 64rem |
| manager, consensus | extract, with a ready count | "2/2 ready" | from 64rem |
| manager, consensus | consensus, something unresolved | "4 to resolve", warning tone | from 64rem |

No figure otherwise: a viewer; role or counts not known yet, or failed; quality
assessment in extract (it has neither required fields nor a ready count);
consensus with nothing left; pending, finalized, cancelled. The stage word folds
with the same rule (hidden from 40rem to 64rem, was 58rem). The ready
denominator is never below the ready count, and no ready count shows until the
project's members are read. The digits are padded with FIGURE SPACE so the chip
does not move while the form is filled.

The chip's accessible name says everything the chip can show at any width:
stage, figure in full words, and "2 of 2 reviewers" when there are reviewers.

**B. Reviewer dots live inside the chip [owner]**, from 80rem, with two or more
reviewers. The second button that opened the same popover goes away. The amber
dot (reviewers differ) sits in the chip at every width, for a manager or
consensus role only: never for a reviewer or a viewer, whatever the data says.

**C. "Unresolved" replaces "divergent" in the header [owner].** The amber dot,
the popover's "N differ" row and the figure count the diverging fields without a
consensus decision, so they go away once each is resolved.

**D. "3 of 12" is a button [owner]** that opens the command palette with the
articles only and the placeholder "Search articles…". Its name is
"Go to article, 3 of 12". ⌘K keeps opening the full palette. When the open
article is not in the list (a report outside the scope) the pager is absent, so
"More options" offers "Go to article…". Arrows, `[` / `]` and the live
announcement are unchanged.

**E. Help moves into "More options" at every width [owner]**, as the dialog the
narrow bar already uses. The bell stays in the bar from 40rem and in "More
options" below. "More options" is therefore always present. Business items
(reopen) come first, then a separator, then the rest.

**F. Compare is an icon with a tooltip below 64rem [owner]** (the word folded at
48rem, without a tooltip). Same name, same pressed state.

**G. No button the server refuses [owner].** A viewer gets no Finish and no
Reopen (menu, palette, banner): `POST /runs/{id}/ready` and `/reopen` need the
reviewer capability. The published notice for a viewer says read-only without
inviting to reopen.

## 3. Approaches

1. **Figure in the chip (chosen).** One place for state; the popover keeps the detail.
2. A second line under the bar: more room, but it takes height from the form.
3. Everything in "More options": the shortest bar, but it hides the count the person works by.

## 4. Reverses

- [`2026-08-22-run-header-article-pager-design.md`](2026-08-22-run-header-article-pager-design.md) D1 and D2: the counter was inert and the picker lived only in ⌘K. People who do not know ⌘K could not choose an article.
- [`2026-07-02-run-header-declutter-design.md`](2026-07-02-run-header-declutter-design.md) §2.4 and §6: no count in the bar, avatars as a second opener, inline help.

## 5. Acceptance

| # | Requirement | Test |
| --- | --- | --- |
| A | each row of the table and each "no figure" case; accessible name | `stage.test.ts`, `RunStatus.test.tsx` |
| B | dots in the chip at 2+; one button; amber dot by role | `RunStatus.test.tsx` |
| C | resolved divergence leaves dot, row and figure | `useRunLifecycleScreen` through `RunScreenShell.test.tsx` |
| D | button opens articles only; ⌘K the whole palette; menu item without a pager | `Worklist.test.tsx`, `RunScreenShell.test.tsx` |
| E | help only in the menu, wide and narrow; bell by width | `Utility.test.tsx`, `Help.test.tsx`, `extraction-review-workspace.ui.e2e.ts` |
| F | icon with tooltip when narrow, word when wide | `Toggles.test.tsx` |
| G | viewer: no Finish, no Reopen in three places, notice wording | `buildTransition.test.ts`, `RunScreenShell.test.tsx` |
| — | no overflow and no overlap at 1240, 900, 700 and 375 px, for reviewer, manager and consensus | `/design-review`, screenshots in the PR |
