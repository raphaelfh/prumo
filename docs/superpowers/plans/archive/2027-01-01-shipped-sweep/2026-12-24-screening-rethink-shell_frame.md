---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Shell frame — implementation plan (slice `shell_frame`, layout PR 1)

> **Archived: historical record, not the current state.** Shipped in #1158.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** the sidebar runs the full height, the one 48px header sits in the content column, and both toggles stay on the same pixel whether their side is open or closed.
**Architecture:** `AppShell` becomes a row: sidebar, then a column with `Topbar` and `<main>`. It draws each toggle once, over the frame, in a pinned box outside `HeaderShell`. Rows under a toggle only leave room for it. Folding is container-query CSS, so the page never remounts. JavaScript measures one thing: whether a focused crumb has just folded (ruling 11).
**Tech stack:** React 19 with React Compiler, Tailwind 4 container queries, Vitest, Playwright.
**Spec:** `docs/superpowers/specs/2026-12-24-layout-standard-design.md`, section A, PR 1 in C, D. Read on `origin/dev` d0d80291.

## Global constraints

- English only in code, comments, commits and copy. Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; no model name anywhere.
- Work in a new worktree cut from `origin/dev`, with its own `npm ci`. Commands run from the repo root. Never `make db-fresh`, `make reset-db`, `supabase db reset`, bare `git stash`.
- Frontend only: no migration, no endpoint, no new copy key (`layout.sidebarToggleAriaLabel` and the callers' toggle labels stay).
- **Run routes do not change.** These files have no diff: `frontend/components/runs/**`, `layout/HeaderShell.tsx`, `layout/PanelToggleButton.tsx`, `layout/MobileSidebar.tsx`, `ui/resizable-panel.tsx`. Two exceptions: `ShellSkeleton`, their first loading frame (ruling 9), and `runs/header/TruncatedText.tsx` with its test (ruling 15).
- React Compiler: no `try/finally` or `throw` in a component body; destructure any `*Ref` prop; read a context where it is used (`Topbar`, the pin), never as a prop from `AppShell`.
- Labels fold to `sr-only`, never `hidden`. Icon-only controls are `IconButton`, or a Button whose label is `sr-only`.
- Keep on the shell root: `data-testid="app-shell"`, `data-project-id`, `data-rail`, `group/shell`, `relative`, `overflow-hidden`. The header is beside `<main>`, not inside it (banner landmark), and no other part of the frame is a `<header>`.
- `SidebarHeader` stays mounted when its row changes, with its `switcher` ref on the dropdown trigger (`leaveGuard.test.tsx`, `ProtocolArrival.test.tsx`).
- Out of scope: `SidePanel` and its 800 px hook (PR 2), view counts (PR 3), run headers (PR 6), page width caps (PR 7).

## Rulings

1. **One toggle node, drawn by `AppShell`.** The spec says the open side's row "holds" the toggle and that the sidebar "takes its toggle as an optional prop". Two nodes, one per state, would lose focus on every toggle and fade with the sidebar's content. So the button sits over the sidebar's row and the optional prop (`pinnedToggle`, passed only by `AppShell`) makes the row leave room. The prototype does the same.
2. **Inset 12px on both sides**, button 28px (36px painted on touch, 44px hit box). Header and sidebar row leave room by padding inside their own slots; `HeaderShell`'s padding stays.
3. **Focus.** A mouse press on the left toggle does not take focus. Closing the sidebar with focus inside it, by any route, moves focus to the toggle; opening moves nothing, but for a focused crumb that folds (ruling 11). The right toggle keeps the button's normal press until PR 2: the split shell does not return focus when it closes, so preventing the press would drop focus to the body.
4. **Folding is in this PR** (check 16): 800, 740 and 600 are `50rem`, `46.25rem` and `37.5rem` of `headerbar`. Inactive counts and Back's word have no element in the header yet; the rule goes in the docs and the code comes with them. Two exceptions for the views, because the tabs do not fit (estimated widths, tabs only: Screening 453 mouse and 494 touch, Quality 395 and 430): on a coarse pointer, and in Screening until PR 3 removes a view, the one menu stays up to 740.
5. **Views start at a fixed place, menu included**: the left slot has a width set by the window, the bar and the sidebar state, never by its text, the active view or the panel. With four views or fewer it may shrink, to no less than 96px, when Save appears on a full row. In Screening it never shrinks: its views differ in whether they have a panel toggle, so shrinking would slide the tabs. PR 2 must check this again with a docked panel.
6. **Sections without views** (Protocol, Articles, Overview, Settings) give the free width to the breadcrumb.
7. **Protocol's actions.** The old thresholds (70, 68 and 90rem) would hide Connect AI agent at 1280, against "never vanish". Now the right slot is as wide as its content: Connect and Versions have words from 740 and are icon buttons from 384 (`24rem`), so they are in the bar at every size of D. Under 384 they stay items of More actions: four 42px touch buttons and the bell leave no room for the word "Protocol" at 320 and 360, which `protocol-board` requires whole. To make room the missing total is drawn from 600 (today 400) and is the menu's first item below. If the touch case fails at 390 or 740, stop and report, do not move the number.
8. **The profile-loading branch of `Topbar` is deleted.** The bar uses nothing of the profile, and its parts own their loading states. That also keeps the hamburger, the left control under 1024.
9. **`ShellSkeleton` follows the frame everywhere**, run routes and `/auth` included: the fallback sits above the router and cannot know the route. It draws the default 280px sidebar.
10. **The header is 48px with its border.** Today the row is 48 and the border adds one, which would break the line beside the sidebar's 48px row. `AppShell` passes `h-12` to `Topbar`; `HeaderShell` is untouched.
11. **Focus on a crumb.** A cut crumb is a Tab stop; when it stops being cut or folds it no longer is one, and the browser would drop focus to the body. `Breadcrumb` then hands focus to the left control that is drawn: the pinned toggle, or the hamburger under 1024. So `mod+B` and crossing 800 never drop focus to the body.
12. **Focus at 740 and 600 is not handed over.** Narrowing the bar with focus on a tab, the menu button, the info button or the missing total loses it, as today at 544. So does crossing 384 on Connect or Versions. The spec asks for this at 800 only.
13. **The split shell's own switch at 640 stays**: Articles and Screening remount their list there today, until PRs 2 to 4 and 8 replace the shell.

14. **Accepted by the PMO on 2026-12-24**: the exceptions of rulings 4 and 7. They keep every control reachable where it does not fit; nothing disappears. The layout spec gets one line for each in Task 3.
15. **`TruncatedText` is no longer frozen** (PMO, 2026-12-24). It replaced its node when the text became cut; its observer kept the detached one, heard size 0 and took the Tab stop and the tooltip back. So a cut name had neither, and ruling 11 had nothing to hand over. It now keeps one node for its life. The run title gains the same fix; the other frozen files stay frozen.
16. **Screening's left slot is `9rem` from 800** beside the hamburger, not `7.5rem`, which cut the word "Screening" with free room in the bar. From 740 to 799 it stays `7.5rem` and still cuts the word, with a mouse as on touch: the tabs need the room.
17. **The root crumb's shrink factor is 99999.** At 999 the section still gave up a tenth of a pixel, enough to cut it to an ellipsis.

## Task 1: header slots and frame

**Files:** create `frontend/components/layout/PinnedToggle.tsx`, `frontend/components/layout/pinRoom.ts`, `frontend/test/appShell.frame.test.tsx`; modify `frontend/contexts/HeaderActionsContext.tsx`, `frontend/components/layout/AppShell.tsx`, `frontend/components/navigation/Topbar.tsx`, `frontend/hooks/useNavigation.ts`, `frontend/lib/copy/common.ts`, `frontend/components/layout/ListDetailSplitShell.tsx`, `frontend/test/components/Topbar.headerActions.test.tsx`, `frontend/components/layout/ListDetailSplitShell.test.tsx`, `frontend/test/components/ArticlesSplitShell.test.tsx`, `frontend/test/components/ArticlesSplitShell.dirtyGuard.test.tsx`, `frontend/test/appShell.routes.test.tsx`.

**Produces:**

```tsx
// contexts/HeaderActionsContext.tsx: a second slot in the same provider, with the same value/setter split
export function usePanelToggle(): ReactNode
export function useSetPanelToggle(toggle: ReactNode): void   // no provider: does nothing

// components/layout/pinRoom.ts: literal class strings, changed together with the inset.
// Not `pinnedToggle.ts`: on a case-insensitive disk `./PinnedToggle` would resolve to it.
export const PIN_ROOM = {
  headerLeft: 'lg:pl-9 lg:@[48rem]/headerbar:pl-6 lg:[@media(pointer:coarse)]:pl-11 lg:[@media(pointer:coarse)]:@[48rem]/headerbar:pl-8',
  headerRight: 'pr-9 @[48rem]/headerbar:pr-6 [@media(pointer:coarse)]:pr-11 [@media(pointer:coarse)]:@[48rem]/headerbar:pr-8',
  sidebarRow: 'pl-12 [@media(pointer:coarse)]:pl-14',
}

// components/layout/PinnedToggle.tsx
export function PinnedToggle({side, ref, children}: {side: 'left' | 'right'; ref?: Ref<HTMLDivElement>; children: ReactNode})
export function PanelTogglePin()   // reads usePanelToggle(); null when the page has none
```

The browser check "nothing under a toggle" proves that the stacked variants win in the right order.

- `PinnedToggle`: `absolute top-0 flex h-12 items-center z-[calc(var(--z-header)+1)]`, `right-3`, or `left-3 hidden lg:flex`; `data-testid="pinned-toggle-<side>"`; `role="presentation"`; on the left, `onMouseDown` prevents the default.
- Frame:

```tsx
<div data-testid="app-shell" … className="group/shell relative flex h-screen overflow-hidden bg-background">
  <MobileSidebar … />
  <ProjectSidebar … />
  <div className="flex min-w-0 flex-1 flex-col">
    <Topbar className="h-12 shrink-0" />
    <PanelTogglePin />
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"><Outlet /></main>
  </div>
</div>
```

  The column has no `relative`: the pin is placed against the shell root. In the DOM the right toggle follows the header.
- `Topbar`, right slot: page actions, then the bell; it takes `PIN_ROOM.headerRight` while `usePanelToggle()` is not null.
- `ListDetailSplitShell`: `useSetPanelToggle(...)` in place of `useSetHeaderActions(...)`. Same button, glyph and shortcut.

**Deletes:** `Topbar`'s loading branch, its `useUserProfile` read and the comments that explain them; from `useUserProfile`, `isLoading`, `error`, `refreshProfile` and their state (`UserMenu` reads only `user`), with the copy key `errors_loadProfileFailed`, used only there; the full-width header row in `AppShell`; the split shell's use of the actions slot; the `useNavigation` mocks in `Topbar.headerActions.test.tsx` and `appShell.routes.test.tsx`, if nothing else there needs them (`leaveGuard.test.tsx` keeps its own for `UserMenu`).

- [ ] Tests first. `appShell.frame.test.tsx` mounts the real `App` with the mocks of `appShell.routes.test.tsx`; its `ProjectView` mock has a text input and fills both slots.
  - The header is not inside `<main>` nor inside the sidebar; sidebar and column are siblings under `app-shell`; there is one `banner`.
  - The right pin is outside the `<header>`, and leaves when the page unmounts.
  - With a profile read that never ends, the bar has "Open menu", "Toggle sidebar", the breadcrumb, the page action, the bell and the panel toggle.
- [ ] `Topbar.headerActions.test.tsx`: the page action comes **before** the bell; the bar without a page action is unchanged; the loading case moves to the frame test. The header comment changes with it.
- [ ] The three split-shell tests render `usePanelToggle()` in their outlet; one new assertion: the actions slot stays empty.
- [ ] Run `npm run test:run -- appShell Topbar ListDetailSplitShell ArticlesSplitShell` red, implement, green; `npm run typecheck`; `npm run lint`; commit `feat(shell): header in the content column, panel toggle in its own slot`.

## Task 2: toggles, sidebar rows, skeletons

**Files:** modify `frontend/components/layout/AppShell.tsx`, `ProjectSidebar.tsx`, `SidebarHeader.tsx`, `SidebarBrandHeader.tsx`, `RouteSkeleton.tsx`, `frontend/components/navigation/Topbar.tsx`, `frontend/test/appShell.frame.test.tsx`, `frontend/components/layout/ProjectSidebar.test.tsx`, `SidebarHeader.test.tsx`, `RouteSkeleton.test.tsx`; comments only: `frontend/components/articles/ArticleSidePanel.tsx`, `ArticlesSplitShell.tsx`, `ListDetailSplitShell.tsx`.

**Produces:** `pinnedToggle?: boolean` on `ProjectSidebar`, `SidebarHeader` and `SidebarBrandHeader`. True: the 48px row takes `PIN_ROOM.sidebarRow`. Absent: today's class string, unchanged.

- `AppShell` draws `<PinnedToggle side="left" ref={leftPin}>` with the `PanelToggleButton` that leaves `Topbar` (same label, `mod+B`), as the **first** child of the root, so Tab goes toggle, sidebar, header, panel toggle, page.
- Focus return, in `AppShell`. It works because `ResizablePanel` keeps its content for the 200ms of the closing animation:

```tsx
useLayoutEffect(() => {
  if (!sidebarCollapsed) return;
  if (document.getElementById('sidebar')?.contains(document.activeElement)) {
    leftPin.current?.querySelector('button')?.focus();
  }
}, [sidebarCollapsed]);
```

- `Topbar`, left slot: hamburger (`lg:hidden`), breadcrumb. It takes `PIN_ROOM.headerLeft` while the sidebar is collapsed, with `transition-[padding] duration-200 ease-out motion-reduce:transition-none`, in step with the sidebar.
- `ShellSkeleton`: a row; `hidden w-[280px] lg:flex` column at full height whose 48px top row holds a 28px block at the toggle's place; then a column with the 48px header and the body.
- `PageSkeleton`: toolbar and rows only.

**Deletes:** the toggle in `Topbar` with its `PanelToggleButton` import, `sidebarCollapsed`/`toggleSidebar` use for it and its wrapper span; `PageSkeleton`'s header bar; `ShellSkeleton`'s full-width header and `w-56`; comments that say "Topbar toggle".

- [ ] Tests first, in `appShell.frame.test.tsx`:
  - There is one "Toggle sidebar", outside `<header>` and `<aside>`, and it is the **same node** before and after a click and after `mod+B`.
  - Focus on the toggle stays there after Enter. Focus in the page input stays through `mod+B` and a mouse click on the toggle, and the input is the same node with its text. Focus on a sidebar entry goes to the toggle after `mod+B`.
  - The left slot has the pin room only while the sidebar is collapsed.
- [ ] With the prop the row leaves room; **without it, its class string is exactly today's** (the run routes' proof). The project row is tested in `SidebarHeader.test.tsx`, the brand row in `ProjectSidebar.test.tsx`. That file stubs `SidebarHeader`: the stub exposes `pinnedToggle`, and a case asserts that it is forwarded, with and without the prop.
- [ ] `RouteSkeleton.test.tsx`: `PageSkeleton` has no `h-12` bar; `ShellSkeleton`'s header is inside the content column and the sidebar column is a child of the root.
- [ ] `appShell.routes.test.tsx` stays green and gains: every entry of `deriveSidebarNav` for a project, clicked in turn, sets its path and keeps the shell mounted (check 17).
- [ ] Run `npm run test:run -- appShell Topbar ProjectSidebar SidebarHeader RouteSkeleton RunWorkspaceShell RunHeader RunScreenShell leaveGuard ProtocolArrival` red, implement, green; typecheck; lint; commit `feat(shell): toggles pinned to the window corners`.

## Task 3: folding, browser checks, docs

**Files:** modify `frontend/components/navigation/Topbar.tsx`, `Breadcrumb.tsx`, `SectionViewSwitcher.tsx`, their tests, `frontend/components/project/ProjectSettings.tsx`, `frontend/components/protocol/ProtocolHeaderActions.tsx`, `frontend/components/protocol/__tests__/ProtocolHeaderActions.connect.test.tsx`, `protocolMissingTotal.test.tsx`; create `frontend/e2e/flows/shell-frame.ui.e2e.ts`, `frontend/e2e/_fixtures/top-bar.ts`; modify `frontend/e2e/flows/protocol-board.ui.e2e.ts`, `protocol-connect.ui.e2e.ts`, `protocol.ui.e2e.ts`; docs `docs/superpowers/design-system/sidebar-and-panels.md`, `.agents/skills/frontend-ux/SKILL.md`.

| Header width | What folds | Where |
|---|---|---|
| under 800 | the root crumb and its chevron, when a section stands beside them. From 1024 up with the sidebar open, also at any width, but only a real project name or its loading shimmer. In Screening the name waits for a 1024 window | `Breadcrumb` |
| under 740 | words of Save (Protocol and Configuration), Connect AI agent, Versions: the icon stays, `title` holds the words; the info button goes | `ProjectSettings`, `ProtocolHeaderActions`, `Breadcrumb` |
| under 600 | the tabs become one menu (under 740 on touch and in Screening); Protocol's missing total goes to More actions, "Nothing missing" goes | `SectionViewSwitcher`, `ProtocolHeaderActions` |
| under 384 | Protocol's Connect and Versions go to More actions | `ProtocolHeaderActions` |
| never | bell, panel toggle | |

- `Breadcrumb` reads `useSidebar()`. The fold classes go on a wrapper around `TruncatedText`. Sidebar collapsed: `sr-only @[50rem]/headerbar:not-sr-only …`. Sidebar open and `project !== undefined`: the same classes behind `max-lg:`, so no two classes compete. "Project name unavailable" and "Unknown project" keep the collapsed classes in both states: the sidebar prints only "Project" there, so this is the one place that says it. The loading shimmer folds like the name, so nothing flashes and goes; its `sr-only` words stay. Beside views, the section crumb loses `shrink-0` and truncates; the root crumb gives way first (ruling 17). Rewrite the comment that points at Topbar's loading state. The test gains a `SidebarProvider`.
- Focus hand-over (ruling 11), in `Breadcrumb`, for both crumbs: a `ResizeObserver` on the crumb's wrapper; if the focused element is inside and is no longer cut (`clientWidth <= 1`, or `scrollWidth <= clientWidth`), focus the first drawn `[data-sidebar-control]` (on the hamburger and the left toggle). It runs before React takes the Tab stop away, because `TruncatedText` only sets state in its own observer.
- `Topbar`, left slot when `getSectionViews(activeSection ?? '')` is not empty. Window variants are stacked on the container ones, so they win.
  - Under 600: `w-[36%] shrink-0`. The menu starts there and takes what is left: centre wrapper `min-w-0`, trigger `min-w-0 max-w-full` with its label in a `truncate` span.
  - Four views or fewer, from 600: `w-48 min-w-24 shrink`; `w-72` from an 800px window and `w-80` from `xl`, except that from `lg` with the sidebar open it is `w-48`.
  - Screening (more than four entries in `getSectionViews`, for every role; PR 3 deletes this branch): `w-[36%]` up to 740, then `w-[7.5rem]`, then `w-36` from 800 (ruling 16); `w-72` from `lg` with the sidebar collapsed, `w-48` from `xl` with it open. Always `shrink-0`. If the touch case fails at 740, narrow this width, not the fold.
  - Without views: `min-w-0 flex-1`, and no centre wrapper. Right slot: `ml-auto shrink-0`.
- `ProtocolHeaderActions`: the labels go in a span, `sr-only @[46.25rem]/headerbar:not-sr-only`, and the icon's margin becomes `@[46.25rem]/headerbar:mr-1.5`, here and on both Save buttons, so a lone icon is centred. Connect and Versions are `hidden @[24rem]/headerbar:inline-flex` for managers and readers alike; on the start box More actions is hidden from `24rem`. The missing total and "Nothing missing" are drawn from `37.5rem`. `aria-label` stays only where `short` differs from `label`. Rewrite the widths comment.

**Deletes:** every `25rem`, `30rem`, `34rem`, `48rem`, `52rem`, `68rem`, `70rem` and `90rem` fold class in the files above (`HeaderShell`'s own 48rem padding stays), `versionsClass`, the equal-split `flex-1` of the right slot.

- [ ] Unit tests first: `Breadcrumb.test.tsx` (name in the DOM in both sidebar states, right classes for each; FAILED and NOT_IN_LIST with the sidebar open do not have the always-on fold; section never folded; the focus hand-over with a fake `ResizeObserver`); `SectionViewSwitcher.test.tsx` (600, and 740 on touch and in Screening, on both controls); `ProtocolHeaderActions.connect.test.tsx` and `protocolMissingTotal.test.tsx` (new thresholds, names unchanged when folded, no empty More actions); a `Topbar` case that the left slot's classes are the same with a short and a 62-character project name, and for every view.
- [ ] `_fixtures/top-bar.ts`: move `setBarWidth` from `protocol-connect.ui.e2e.ts` and make one `barFaults` of the two copies (`protocol-connect`, `protocol-board`): the scroll check of the first, the `wholeCrumbs` option of the second, and overlaps now count both pins. The Protocol specs and the new one import them.
- [ ] Protocol specs:
  - `protocol-connect`: `drawn()` becomes total from 600, connect and versions from 384; bar widths 360, 383, 384, 599, 600, 739, 740, 799, 800, 1088, 1440, 1600; touch widths 390, 600, 740, 768, 1120, 1440; the reviewer's comment and width. Its 360px phone test stays.
  - `protocol-board`, phone bars: add 390 to 320, 360, 375, 414, whole crumbs at all; the total is in the menu at each; Connect and Versions are buttons from 390. "The bar at 544, 768, 1088 and 1440px": 544 becomes 600, set the bar, not the window; Versions is a button at each; drop "the whole width of the window". Lines 353 to 358: after a save the focus goes to Versions, now drawn at 1280, and Enter opens the dialog without the menu.
  - `protocol.ui`: `openVersions` clicks the button at 1280. Its phone cases (from line 493) stay.
- [ ] `shell-frame.ui.e2e.ts` (project `local-ui`, `loginViaUi`, `E2E_PROJECT_ID`):
  - **Frame**, at 1440x900, 1280x720, 820x1180, 390x844, on `/`, `/settings` and each project section: `scrollWidth <= innerWidth`; one `header`, 48px high, top 0, right edge at the window's; from 1024 the sidebar starts at 0,0 with the window's height, its first row is 48px and the header starts at its right edge; below 1024, "Open menu" is in the header.
  - **Toggles move 0px**: left on Articles at 1440 and 1280, right on Articles at all four sizes; box compared before, on every animation frame during and after a click, then the shortcut.
  - **Nothing under a toggle**: neither pin's box meets a control or painted crumb of the header or the sidebar row, open and closed, mouse and touch. `barFaults` is empty, hamburger against first tab included, on Screening as a manager and on Quality assessment, mouse and touch, at bars of 390, 600, 640, 739, 740, 800 and 820, and in a 1024 window with the sidebar at 280 and at 400.
  - **Views stay put**: on Data extraction the first tab's left edge is the same after choosing each view; on Screening, before and after the record panel toggles, and across its views. At 1440, 820 with touch, and 390, where it is the menu button's left edge.
  - **800 px**: on Articles with a record open, type in the list's search field and mark its node; go 820, 799, 780, 801, 820 wide. Same node, text, focus, scroll position and open panel each time. Repeat with focus on the panel toggle, and on Protocol with unsaved text in Title. Repeat the search field case across 740 (760, 720, 760). Across 600 (601, 599, 601) use Protocol's Title: Articles would cross its own switch at 640 on the way down (ruling 13).
  - **Folding**, sidebar collapsed: bars of 800/799, 740/739, 600/599 on Data extraction and on Configuration with an unsaved edit: what is painted changes as in the table, the accessible names do not. With the sidebar open at 1440 the project name is folded, and with a failed projects read "Project name unavailable" is painted; bell and panel toggle are visible at 390.
  - **Focus**: `mod+B` from a sidebar entry gives focus to the toggle; from the search field focus stays. On Data extraction of a new project with a 62-character name (`createProject`), the name cut and focused, sidebar collapsed: `mod+B` at 1100 gives focus to the toggle, going from 801 to 799 gives it to the hamburger. Never the body.
  - **Targets**: toggles, bell and hamburger at least 24px, and 44px hit boxes with `hasTouch`, at 390 and 1280.
  - **Every sidebar entry opens** at 1440: click each entry; its URL and section name follow, with no error boundary.
  - Run `npx playwright test --project=local-ui shell-frame protocol screening.ui articles-side-panel projects pdf-collapsed-default` if a local stack is up and this worktree serves the web app (`E2E_FRONTEND_URL`), else say that CI runs it.
  - Run `npx playwright test --project=local-hitl extraction-review-workspace` on the same stack and record the result and SHA in the PR. CI skips `local-hitl` for these files, so without a stack report this check as not run.
- [ ] Docs, in the same commit as the code they describe:
  - `sidebar-and-panels.md`: §1, one toggle at a fixed place, drawn by the shell over the open side's 48px row; §3, the header row holds the toggle's room and is 48px with its border; §8, toggling leaves focus alone and closing with focus inside returns it to the toggle (delete "expanding moves focus to the first nav item"). Panel and `Sheet` rules wait for PR 2.
  - `frontend-ux/SKILL.md`: §2 (toggle sentence; the header is in the content column; actions, bell, panel toggle in that order), §9 rule 10 and §10 rules 4, 5 and 9 (800, 740, 600; fixed start of the views; where the panel toggle is), plus the rule for counts and Back's word for the PRs that add them.
  - Update `last_reviewed`; run `bash scripts/docs/check-frontmatter.sh`.
- [ ] Look at the result with `/design-review` on Articles, Data extraction, Screening and Protocol at the four sizes, in both themes, beside prototype `R`.
- [ ] Full gate: `npm run test:run`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`, `python3 scripts/fitness/check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `npm run build` (React Compiler). `git diff --stat origin/dev...HEAD -- frontend/components/runs frontend/components/layout/HeaderShell.tsx frontend/components/layout/PanelToggleButton.tsx frontend/components/layout/MobileSidebar.tsx frontend/components/ui/resizable-panel.tsx` prints only `TruncatedText` and its test. Commit `feat(shell): one set of fold widths for the header`.

## Acceptance checks of D

| Check | Here | Proof |
|---|---|---|
| 1 page scroll, one 48px header, no margin | yes | e2e Frame |
| 2 toggles move 0px | yes | e2e Toggles; same node in `appShell.frame` |
| 14 targets | frame controls | e2e Targets |
| 15 focus after toggling | sidebar; the panel's part is PR 2 | `appShell.frame`; e2e Focus |
| 16 folds at 800, 740, 600 | yes, with the exceptions of rulings 4 and 7; counts and Back's word when they exist | unit classes; e2e Folding; Protocol specs |
| 17 every entry opens | yes | `appShell.routes`; e2e |
| No remount, no lost focus at 800 (section C) | today's pages; PR 2 repeats it for `SidePanel` | e2e 800 px; same input node in `appShell.frame` |
| Run routes unchanged | yes, but for rulings 9 and 15 | `git diff` with `TruncatedText` and its test only; class strings without the prop; run unit specs; `pdf-collapsed-default` in CI; `extraction-review-workspace`, run by hand in Task 3 |
| 3 to 13 | no: they need `SidePanel` or the screening screens | PRs 2 to 4 |
