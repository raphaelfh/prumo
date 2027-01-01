---
status: in_progress
last_reviewed: 2026-12-24
owner: '@raphaelfh'
---

# Layout standard: one frame, one header, one right panel — design

> **Delivery, 2027-01-01:** PRs 1 to 4 shipped with screening. PRs 5 to 8 are open.
>
> **Status:** Asked for by the owner on 2026-12-24 as the condition for the screening redesign
> (`2026-12-24-screening-rethink-design.md`): use the whole screen and standardise the header and
> the side openings, as Claude does. PRs 1 to 4 ship with screening; 5 to 8 follow in a run of
> their own · Owner: @raphaelfh · Ceiling: prod

**Evidence.** Linear made its headers the same on every page because actions had no predictable
place (Mar 2026). Figma tried floating panels and went back to fixed, resizable ones (Oct 2024).
VS Code, Claude and others share the collapsible left side, docked right side and remembered
layout. No controlled study of docked against overlay panels for screening was found. Line
length: WCAG 2 AAA allows 80 characters. Sizes are opinion unless marked **measured** or **code**. "Content" is the column between the two sides.

## A. App standard

**Frame.** Edge to edge: sidebar, content, right panel, each full height; no outer margin. The Topbar, now above the sidebar (**code**: `AppShell.tsx`), moves into the content column.

**Header.** One 48px row on every page, never a second. PDF and list tools stay with their content.

- **Left:** sidebar toggle, Back (inside a record only), project / section.
- **Centre:** views, with counts, starting at one fixed place: they do not slide when a label or
  panel changes.
- **Right:** page actions, notifications, panel toggle.
- **Toggles** are pinned to the window's top corners; an open side's 48px top row holds its toggle in the same spot. They sit outside `HeaderShell`'s
  padded row, at one fixed inset; that padding does not change, because `RunHeader` uses it. Under
  1024 the left control is today's hamburger, in the header.
- **Folding** by header width. Under 800: project name (also whenever the sidebar shows it). Under 740: inactive views' counts, Back's word; page actions become icon buttons in the same place and never vanish. Under 600: views become one menu, with counts. Labels fold to `sr-only`; notifications and panel toggle never fold.
  - Exception, views: on touch (a coarse pointer), and in Screening until PR 3, they are one menu up to 740, because the tabs do not fit.
  - Exception, Protocol: Connect AI agent and Versions move to More actions while the header is under 440.

**Left sidebar.** As today: 280 (240 to 400), `mod+B`, remembered; a menu drawer under 1024.

**Right panel.** One per page, one view at a time.

- **Docked:** content narrows, no dimming. Its top row, level with the header, holds the view name (a menu of views) and the toggle.
- **Size:** 360 default, 320 minimum, maximum 640 or half the room it shares with content. Content keeps at least 480, measured live; if it cannot, the sidebar steps aside while the panel is open: a separate flag that is never
  saved or synced. `mod+B` then opens the sidebar and closes the panel. Drag, arrows, Home/End; double-click resets.
- **Remembered:** open state and width, per person and page type (key holds the user id; this browser only). The last view too, except that a record starts at its main view.
- **Shortcut:** `mod+Shift+B`, already used by the split screens and run PDF (**code**). Chrome uses it for the bookmarks bar; who wins is untested.
- **Focus:** toggling leaves focus alone. Choosing a view focuses its heading. Closing with focus inside returns it to the toggle. Esc leaves a secondary view before the page's own Back.
- **Nothing chosen:** the page's views, each with icon, name and its key if any. Never a count or hint about AI. A page without views has no toggle.
- **Never opens by itself**, only when an action asks for its content.
- **Role** `complementary`, not dialog, so `isDialogOpen` (**code**) will not pause keys; pages must (section B).
- **Window under 800, or a phone on its side:** a view covers everything below the header, with **Close**. A record's main view takes at most 60% of the height, above the answers.

**Overlays stay right for** confirming, one short form, publishing (`TemplateConfigDiffSheet`), the phone menu, and batch details (the bell opens them anywhere). All else is a panel view.

**Full width.** No page has a maximum width. Running text is capped at `36em` from the left gutter, so opening the panel does not move it. Today's `68ch` at 15px gives 85 to 92 characters a line in the system font; `36em` at 16px gives 70 to 76 (**measured**, Chrome).

## B. Screening

**Two placement changes to R; flow, words and keys stay.**

1. **Answers leave the rail** for an **answer bar** at the bottom of the content: answers left, last record's result right, both in fixed places whatever the panel does.
2. **Home rows open panel views**, not in place (changes spec 3.1).

**Views:** Criteria (main view of a record), Setup, Key terms (`W`), Keys (`?`), Removed (Duplicates). `L` opens Setup at the line. `Methods text` is a view too. **Setup** stays in the header; the `?` button goes. Counts in the header
come from one hook keyed by the project id in the URL.

**Blinding**

- A closed panel requests no AI result: a sent result counts as seen.
- Criteria is keyed by record and phase: no old findings beside a new title.
- `R` and `B` ask for findings, so they open Criteria; its earlier state then returns.
- Beside an unanswered record, Key terms neither requests nor counts AI suggestions.
- With another view open, answer keys do nothing and the bar says "Answer keys wait while Setup is open. Esc closes it." Buttons still work.

| Screen | At 1440 | What fills the space |
|---|---|---|
| Home | Panel closed, content 1160 | Left: count, button, last result. Right: rows. Below: "Your last answers", ten rows, no AI result; a click is Look again |
| Title and abstract | Content 800, Criteria 360 | Text 576, then 160 of details: journal, year, type, language, source, PMID, DOI (under the text when content is below 800) |
| Full text | Content 800, Criteria 360 | PDF. `E` turns Criteria into "Which criterion rules it out?"; if closed, that list rises above the bar |
| Look again | As reading | Marked passages; match and findings in the panel; Keep in the bar |
| Second look | Full-width table | Record, why it is here, both answers |
| All records | Full-width table | Record, year, source, answer, match where today's rule allows |
| Duplicates | Copies side by side | Differing rows first; `S`, `D` in the bar; Removed in the panel |
| Setup | Panel | Who decides, AI match, the line |

| | 1280x720 | 820 | 390 |
|---|---|---|---|
| Reading, Look again | Content 640 | Panel 320, content 500; result above answers | Text, bar; **Criteria** opens over the lower text, answers visible |
| Full text | PDF 640 | PDF 500 | PDF, bar; reasons in the Criteria place |
| Home | Two columns | Two columns | One column, no last answers |
| Lists | Table | Table | Cards |
| Duplicates | Side by side | Side by side | Copies stacked per row |
| Setup, terms, keys | Panel | Panel 320 | Full screen, Close; bar covered |

First visit: Criteria open on records from 800 up; closed elsewhere.

## C. Build order

`knip` fails unused components, so the panel ships with its first user.

| PR | Does | Deletes |
|---|---|---|
| 1 `shell_frame` | Header in content column, full-height sidebar, pinned toggles with their own slot. The sidebar takes its toggle as an optional prop that only `AppShell` passes; `RunWorkspaceShell`, `RunHeader` and their toggles stay as they are until PR 6. Page actions move left of the bell; toggles stay while the profile loads. `ShellSkeleton` and `PageSkeleton` follow the frame, the second without a header bar. Updates `Topbar.headerActions.test.tsx`, the split-shell tests, and the toggle, focus and folding rules in `sidebar-and-panels.md` and `frontend-ux` | Topbar's toggle; split shell's use of the actions slot |
| 2 in `dedup_screen` | `SidePanel` in `AppShell`, filled by portal so page state survives; Removed, Keys (only what the page binds today); updates the panel and `Sheet` rules in the same two documents | `DuplicatesWorkspace` |
| 3 `title_screen` | Answer bar, Criteria, Setup. Until PR 4 Full text keeps its split shell; its settings links go to the title and abstract home with Setup open | `ScreeningSettings` |
| 4 `fulltext_screen` | Reasons in Criteria, wide PDF; removes props left without a caller, `RunSplitShell`'s `nested` first; `RecordStatusChip` and `ScreeningParts` stay | `ScreeningWorkspace`, `AssignmentView`, `FullTextRecordView`, `ScreeningRecordPanel`, `CriteriaPanel`, `ShortcutsHelp`; the plan settles `FullTextDecisionPane`, `DecisionButtons`, `ConflictRulingForm`, `ScreeningRecordList`, `ScreeningRecordTable` |
| 5 template configuration | Inspector, version history as views | Docked/sheet fork, `TemplateVersionHistorySheet` |
| 6 runs | Same header order; PDF width remembered. PDF stays in `RunSplitShell`: moving reloads it. `mod+Shift+B` moves out of `PanelToggle` before that goes | `RunHeader`'s two toggles |
| 7 width caps | Overview, Methods, PRISMA, audit, analysis, settings (calibration goes with `ai_match`, the article form with PR 8); Protocol with its session. Dashboard: Active and Archived become header views, New project a page action, search and sort stay with the list | `max-w-*` page wrappers |
| 8 Articles | Record, then external selections, as views; guard unsaved edits | `ArticlesSplitShell`, `ListDetailSplitShell`, `ExternalSelectionSheet` |

Base: `ui/resizable-panel.tsx`. Fix first (**code**): unmounts content when closed, arrow keys ignore the side, saves only width, handle has no name. Also its click, Enter, Space and snap all collapse the panel, and it has no Home/End or
double-click: on the right panel a click does nothing, double-click resets, and only the toggle
closes. Copy `PaneResizer`'s live floor. Keeping content mounted, no collapse by click or snap, the name and Home/End are options
that `SidePanel` turns on: the sidebar relies on unmounting, and `resizable-panel.test.tsx` stays
green. (`ui/resizable.tsx` exports the same name; it is not this file.) One new hook holds the
800 px switch, with one content tree on both sides of it. Crossing 800 px must not remount content or lose focus. Until PR 8 a page has a split shell or `SidePanel`, never both: same shortcut.

## D. Acceptance checks

At 1440x900, 1280x720, 820x1180, 390x844. Until PR 6, checks 1 and 2 cover `AppShell` routes; for
run routes `shell_frame` proves that nothing changed. The left toggle is checked from 1024 up.

1. No horizontal page scroll; one 48px header; no outer margin.
2. Each toggle moves 0px between open and closed.
3. Toggling the panel moves text and answers 0px sideways, unless the sidebar steps aside.
4. All answers are inside the window, panel open or closed; on 390 with Criteria open too.
5. Docked content is never under 480, after any drag or resize.
6. No sample abstract line exceeds 80 characters.
7. Open state and width survive reload and differ between two users of one browser.
8. Default setting, unanswered record: using every view returns no match, finding or suggestion for it and stores no view.
9. With Setup open, `I`, `M`, `E` store nothing; after Esc, `I` stores one.
10. After an answer, no frame shows old findings beside the new title.
11. Typed panel text survives closing and reopening.
12. `mod+Shift+B` toggles once per press in Chrome, Safari, Firefox; otherwise no shortcut is shown.
13. The resizer is named; its arrows follow the visual direction.
14. Targets: 24px mouse, 44px on any coarse pointer.
15. Focus goes where section A says after toggling, choosing a view and Esc; the last view returns.
16. Header labels fold at 800, 740 and 600 without losing their accessible name.
17. Every sidebar entry opens: `appShell.routes.test.tsx` and one E2E pass. PRs 5 to 8 repeat 1 to 5
    and 11 on the screens they change.
