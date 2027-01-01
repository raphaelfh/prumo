---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Search planning: Sources in Articles (slice `sources`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1197.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Articles gets two views, Articles and Sources. Sources shows each planned database and register as one row, runs the protocol's query, folds repeated runs, and is the only place that imports a search.

**Architecture:** Frontend only. A context, `ViewActiveContext`, says whether the view around a component is on screen; the shared shortcut hooks, header slots and dialog contents ask it, so a hidden view is silent by one rule. `SearchSection` stays the owner of panels, runs and dialogs, and draws a pure model (`sourceGroups`) of the stored rows and the protocol's databases. The protocol's query comes only from `GET /search-strategy/protocol`.

**Tech Stack:** React 19 with React Compiler, react-router, TanStack Query, shadcn/Radix, Tailwind v4 container queries, Vitest with MSW, Playwright. No new library, no backend code, no migration.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`: R6, R7, R8, 4.1 (results pane), 4.3, 4.4, 4.6 row Sources, section 5 row `sources`, sections 6 and 7.

## Check against the real code before Task 1

`place` is finished at `23b5c7bd`; each point below was checked there on 2026-12-27. `workspace` and `titles` are still plans: what they change is marked, and is looked at again on the merged code. Where the code differs, the code wins for names and the spec for behaviour. Write each difference in the ledger. A difference that changes behaviour goes back to the plan's author.

1. **Seen.** `useProtocolQuery(doc, strategyVersion, enabled)`: a 404 is not retried, any other failure once. Its key is `protocolKeys.searchQuery(projectId, baseVersion, strategyVersion)` under the prefix `protocolKeys.searchQueries(projectId)`. Its fetch and retry are written inline: Task 2 takes them out to share them. `fetchProtocolQuery` and `ProtocolQueryRead` are in `services/strategyService.ts`.
2. **Seen.** `searchState.ts` exports `sameQuery` and `searchState`; `view.ts` exports `searchViewLink` and `oldStrategyLink`, whose only caller besides its test is `OldLinks.tsx`. The comments of `OldLinks.tsx` speak of Sources at the old address: Task 1 rewrites them.
3. **Seen.** Only `hooks/protocol/useProtocolDocument.ts` invalidates `searchQueries`: after Save to protocol, and after one that failed. Autosave and Use the protocol's strategy do not; they change the version in the key of `useProtocolQuery`. The key of Sources holds no version, so it relies on `ask()` (Task 3).
4. **Seen.** `StrategyView` holds the run (`useRunPubmedQuery(projectId, {why, visible})`) and passes `run` and `primaryInSlot` to `StrategyCheckPane`; `split`, `limitId` and `reasonId` are local to the pane; `saveIsSecond` belongs to `ProtocolHeaderActions`. Run is drawn when `canReview && queryText !== null && result`; `titles` adds `!failed`. `TotalBar` in the plan of `workspace` repeats nothing of Run.
5. `strategy.sentToPubmed` is made by `titles` (Task 4): "Checking, showing records or running sends…". `search.sentToPubmed` exists and says "Checking or running sends".
6. **Seen.** **Go to Sources** in `SaveToProtocol`, and the one in `StrategyCheckPane`: `guardedNavigate` to `/projects/<id>?tab=search`.
7. **Seen.** `searchHarness.tsx`: `LIST_PATH`, `STRATEGY_PATH`, `DOCUMENT_PATH`, `REGISTER_PATH`; the buttons "Strategy view", "Sources view", "Document view", "Board view", "Go to PRISMA", "Go to another project", "Go to the paste panel", "Go to another panel", "Sign out"; `renderSearch(path, {protocol, read, queries})`; `createProtocolServer()` of `test/helpers/protocolFixtures.ts`, whose `query` has `gets` and `fail`. There is no Articles view in `Shell`, and `serveSearches` sends no `compared_with`.
8. **Seen.** `pubmedRoute(page, {count?})` answers the check, the run, the counts, the known articles and MeSH, and returns `{runs, checks}`. The count is 1,234 unless given; a run is stored nowhere (`sync_run_id: null`). Cases: "build, save to protocol, and the start box is still offered", "a text and a date typed in the protocol are asked about", "a run stays, and Go to Sources asks about a title edit", "the old link opens Search", "a viewer reads".
9. **Seen.** No header slot is written from a component that stays mounted while hidden, but for `ProtocolPage`, which keeps its own `visible` props; this slice does not change them. Again on the merged code: `grep -rnE "useSet(HeaderActions|HeaderBack|PanelToggle|SidePanelDocked)" frontend --include='*.tsx'`.
10. **Seen.** Every reader of the old section has an owner in Tasks 1, 6 or 7. Again on the merged code: `grep -rnE "tab=search|'search'|navSources" frontend backend/app --include='*.ts*' --include='*.py' | grep -v "t('search'"`. `'search'` in `ProtocolPage`, `ProtocolBody` and `Breadcrumb.tsx` is the view of the protocol and stays.
11. **Seen.** `backend/AGENTS.md` and `current-strategy.md` name the resolver and the writer as the only ones; Task 7 only adds who starts a run.
12. **Seen.** The articles list after an import started in Sources: the code already refreshes it, and nothing is added. `useSearchWrite` calls `trackSearch`; `useSearchImportTracker(projectId, refreshArticles)`, mounted in `ProjectView`, refreshes when that run ends; files refresh through `hooks/articles/useImportRis.ts`. Task 1 only proves it with a test.
13. **Changed.** `useSearchWrite` has an option `visible` (default `true`): away = unmounted or not `visible`, read through a ref that an effect writes, before and after the refresh. `useRunPubmedQuery` passes it on, only `StrategyView` gives it, `useRunRegister` does not. `told` does not exist. TanStack still calls the `mutate` callbacks and sets `error` after `onSettled` has finished.
14. **Seen.** `ArticlesSplitShell.tsx` owns `dirty`, `lastSelection` and `pendingAction` (`select`, `collapse`), and drops a typed form in silence when the URL's selection goes away. Task 1 changes that.
15. **Seen.** `pdf-viewer/PrumoPdfViewer.tsx` returns early when `root.offsetParent === null`, so a `hidden` tree is already deaf to Ctrl+F.

## Global Constraints

- **Rulings after `place` was built (they win over the text below).** 
  - A run that ends while its view is hidden is told once, and nothing on return (spec 4.4). In Task 1 the three cases of `StrategyOutOfSight.test.tsx` 'it is told once, and the view still says it on return' become 'told once, and nothing on return'; Task 6 deletes them with Run.
  - The empty state is drawn only with no search, nothing planned and no working strategy, always with **Build a search**. `search.emptyPlanned` and its branch go in the task that makes PubMed's row show for a working strategy; the test on it becomes one on that row.
  - **Add files or log a search** shows for everyone who may review, also with no search.
  - Task 6 also rewrites 'a review half written stops neither the save nor the run' (`PeerReview.test.tsx`, from `workspace`) to the save only, and the test 'the PubMed notice names showing records' (from `titles`).
  - Task 7 grows the end-to-end case it renames; the steps `workspace` and `titles` added to it (figures, review, reload, records) stay.
  - End-to-end runs on this machine use the installed browser through `pw.local.config.ts`, `e2e-env.sh` and `e2e-up.sh` of the rollout ledger (`.superpowers/ledgers/2026-12-26-search-planning-rollout/e2e/`), copied into the slice's workspace; never a download.
- **Start gate.** `server`, `place`, `workspace` and `titles` are in `origin/dev`, and `dev` is merged here: `test -f frontend/hooks/protocol/useProtocolQuery.ts && test -f frontend/e2e/flows/search-planning.ui.e2e.ts && test -f frontend/components/search/strategy/TotalBar.tsx && test -f frontend/components/search/strategy/PubmedRecords.tsx` exits 0 (correct a path against the sibling's merged diff, not by dropping it). Else stop.
- Before Task 1 copy this plan and the spec from `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query` over the same paths here.
- Work only in this worktree. `npm ci --prefer-offline` if `node_modules` is empty. Never a bare `git stash`. The local database is shared: no migration, no `make db-fresh`, no `reset-db`. Never print `backend/.env`.
- One PR to `dev`. Every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and names no model.
- **Privacy.** No query, term, database name, label or note in a URL, a log, a query key, a toast id or browser storage.
- **Nothing here changes a PRISMA number, a stored run or the server's order.** Order and folding are display only. `git diff --stat origin/dev -- backend` lists only `backend/AGENTS.md`.
- **A run started from a row sends the `query_text` and `strategy_version` the server returned**, never a text printed in the browser.
- **Sources only reads the strategy**: it uses `useStrategyRead`, never `useStrategyDraft`.
- No call to the real PubMed, a register or a model in any test.
- Text on screen goes through `t(ns, key)`; a person's own text is put in with a function (`.replace('{{name}}', () => name)`). A key or export lands with its first use and goes with its last, in the same task.
- No text judges a result, and none tells the person to change the strategy's own dates to split a run.
- React Compiler: no `try/finally`, no `throw` in `try` in hooks or components; destructure `*Ref` props. Services return `ErrorResult<T>`.
- No file above 800 lines. `ArticlesList.tsx` has 759. `PastePubmedPanel.test` (783), `RegisterPanel.test` (681) and `LogSearchPanel.test` (660) take changed lines only; new tests go to new files.
- Icon-only controls are `IconButton`. No height, padding or fill class on a `Button`. A folded label is `sr-only`, never `hidden`. One filled button on Sources: the PubMed row's.
- **No colour.** State is icon and words, `text-muted-foreground` or `text-destructive`. Hues are slice `colour`.
- **Out of scope:** colour; the Import menu of Articles (it stays); what happens to the article form when the person leaves Articles for another section.

**Gates**, before every commit, from the worktree root:

```bash
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

Expected: exit 0 and no line with `FAIL`. Never `scripts/fitness/run_all.sh`. "Run red" and "run green" mean `npm run test:run -- <files of the task>`; green = all pass. Commit = `git add` of the files named, then the message plus the trailer.

## Review Focus

| Failure | Pinned by |
|---|---|
| A database reached through another platform is run as PubMed | `sourceNames.test.ts` "a vendor's name is never PubMed" |
| An old protocol query is run after the protocol changed | `sourcesFresh.test.tsx` "the protocol was saved meanwhile: nothing is sent, and the row says why" |
| A search is run twice from a stale list | `sourcesFresh.test.tsx` "a colleague ran it between the read and the press…", "the run was saved but the list could not be read again…" |
| Two presses import twice | `sourcesFresh.test.tsx` "two presses in one tick make one run" |
| A run that ends while Articles is shown is told to nobody, or twice | `RunEndedToast.test.tsx` "%s, %s, while Articles is shown: one toast, and nothing on return" |
| A typed article form is lost on a way back to Articles | `ArticlesPage.test.tsx` "%s, from Sources, finds the title as typed" |
| The hidden Articles view deletes, selects or filters by a key press | `ArticlesPage.test.tsx` "on Sources the shortcuts of Articles do nothing" |
| Pasted text is lost, or asked about, on a view change | `ArticlesPage.test.tsx` "a pasted query stays through a view change and asks nothing" |

## How it behaves, and what we decide

**Which row runs what**

| Row | `origin` / state | Offer | What it sends |
|---|---|---|---|
| PubMed | `saved`, count ≤ 9,999 | **Run and import N records** | resolver's `query_text` + `strategy_version` |
| PubMed | `saved`, count > 9,999 | Run off with the reason; **Split and run in parts** | opens the paste box with the query; each edited part runs as pasted, without a version |
| PubMed | `typed` | **Check it as a PubMed query**; with a working strategy also **Run the working strategy** | the box with `protocol_text`, no version; or the working strategy's `query_text` + `row_version` |
| PubMed | `none` | **Run the working strategy**, else **Build a search** | as above |
| ClinicalTrials.gov | any | **Search ClinicalTrials.gov** opens the panel | `strategy_version` of the document shown + concepts picked |
| WHO ICTRP, any other | any | **Log a search** with source, kind and label filled | the log form |

**Menu of a run.** *Update search* on PubMed opens the paste box with the protocol's query (else the working strategy's); while the text is as opened the run sends its version, once edited it sends none. *Repeat the exact query* opens the same box with the row's stored `query_text` and no version: it is today's *Run again*, renamed. *Update search* on a ClinicalTrials.gov row opens its panel.

**The count.** While Sources is on screen, PubMed has no live run and the person may review, the row's query is checked once per version without a press: "Run and import N" needs N. The line on what is sent to PubMed stands under the row. Its cache key is project, `protocol` or `working`, version, `saved_at`, and it is kept while the page lives; a typed text is never counted, nor anything while the view is hidden. The answer also keeps the text it was asked with, and Run is on only when that text is the one on offer.

**Freshness.** The resolver and the searches list are read again together: on mount, on every return to the view, on window focus, and after a refused or lost run. "Window focus" is TanStack Query's `focusManager` (the browser tab is shown again), not the raw `focus` event, which would turn Run off under the very click that brings the window forward; two windows side by side are covered by the press. While either is asked the row keeps its words and Run is off; when either failed, nothing runs until **Try again** has read both. The 3 s polling of a running import is not such a question and turns nothing off; a poll that fails does.

**The press** reads both again and only then sends. It sends when the fresh query has the text shown (with the fresh version) and PubMed has no live run whose id the row did not show. Else nothing is sent, the row is drawn from the fresh reads and says why. A working strategy edited meanwhile is refused by the server's 409.

**PubMed's row** is there when PubMed is planned, when the protocol holds a query, or when there is a working strategy: the workspace's Run goes, so this must stay its way in.

**Groups.** One group per source; `other` by its label, trimmed and case ignored. Newest = latest `searched_on`, then the server's order. Order in a section: needs action (an import that failed, can be retried, or a file not complete, in the newest or an earlier live run), planned (the protocol's order), done (newest first), then sources with withdrawn runs only. An import under way is not "needs action".

**Leaving.** One `useLeaveGuard` on the page, the one in `usePanelGuard`. Moving between the two views never asks. The article form keeps its own question, asked when another article, a collapse, or a move inside Articles that takes its selection out of the URL would drop it; it is not a leave guard, so the two never meet.

**A run that ends while its view is hidden** counts as one whose view is gone: one toast then, nothing on return. Back before the answer: the alert in the view, no toast. It moves nobody.

**Mixed versions.** New browser, old server: the resolver answers 404, so there are no planned rows and no "different" line; the PubMed row offers the working strategy with its version, as the workspace did; the list, panels and registers work; `compared_with` absent means `working`. Old browser, new server: no contract changed. The two can be deployed in either order.

### Exact copy

New keys in `lib/copy/search.ts` unless another module is named; **T** = task.

| Key | Text | T |
|---|---|---|
| `articles.viewArticles` / `articles.viewSources` / `articles.viewsLabel` | Articles / Sources / Articles views | 1 |
| `planned` | Planned | 2 |
| `plannedOwnQuery` | Planned · needs its own query | 2 |
| `notSearched` | Not searched | 2 |
| `logThis` | Log a search | 2 |
| `otherRuns` / `otherRunsOne` | {{n}} other runs, also counted in PRISMA / 1 other run, also counted in PRISMA | 2 |
| `withdrawnRuns` / `withdrawnRunsOne` | {{n}} withdrawn runs, no longer reported as a source / 1 withdrawn run, no longer reported as a source | 2 |
| `earlierUnfinished` | An earlier run did not import all its records. | 2 |
| `typedByHand` | The protocol's text was typed by hand | 3 |
| `checkTyped` | Check it as a PubMed query | 3 |
| `runWorking` | Run the working strategy | 3 |
| `workingNotThere` (not known yet who can save to the protocol) | Not in the protocol yet. | 3 |
| `workingNotSaved` | Not in the protocol yet. A manager saves it in Search. | 3 |
| `workingSaveIt` (who can save to the protocol) | Not in the protocol yet. Save it to the protocol in Search. | 3 |
| `workingTooMany` | Strategy in Search: {{count}} records. One search can bring in {{limit}}. | 3 |
| `workingUnsaved` | The strategy in Search has changes that are not saved. | 3 |
| `splitAndRun` | Split and run in parts | 3 |
| `strategyDiffers` | The strategy in Search is different. Sources uses the protocol's query. | 3 |
| `sourcesUnread` | Could not read the protocol and the searches. Nothing runs until both are read. | 3 |
| `protocolUnread` / `searchesUnread` | Could not read the protocol. Nothing runs until it is read. / Could not read the searches. Nothing runs until they are read. | 3 |
| `ranMeanwhile` | PubMed was searched meanwhile. Nothing was run. | 3 |
| `protocolChanged` | The query changed before this run. Nothing was run. Look at the new count. | 3 |
| `register.fromProtocol` | Concepts of the strategy saved in the protocol. | 4 |
| `register.fromWorking` | Concepts of the strategy in Search, which is not in the protocol yet. | 4 |
| `updateSearch` / `repeatExact` | Update search / Repeat the exact query | 5 |
| `updateDiffers` | This query differs from the one of the last run. | 5 |
| `updateEnds` | This query stops at {{date}}, so it leaves out later records. | 5 |
| `updateStale` | The query changed after this box was opened. Close it and choose Update search again. | 5 |
| `addMenu` | Add files or log a search | 5 |
| `importFiles` | Import files | 5 |
| `articles.runPlanned` | Run planned searches | 5 |
| `strategy.overLimit` | PubMed gives at most {{limit}} records of one search. Sources, in Articles, can run it in parts. | 6 |

Reused as they are: `run`, `runOne`, `runZero`, `running`, `checking`, `check`, `retry`, `tooMany`, `tooManySplit` ("the existing advice"), `sentToPubmed`, `pasteOpen`, `logOpen`, `strategy.build`, `register.title`, `register.offerRegister`, `register.offerIctrp`, `protocolSearch.openSearch`, `protocolSearch.goToSources`. Read `sentToPubmed` in Task 3: it must be true of a check nobody pressed; it says "Checking or running sends", so it stays.

## Requirement map

| Spec sentence | Task |
|---|---|
| 4.3 Views Articles (default) and Sources in the top bar, `articlesTab=sources` | 1 |
| 4.3 Groups Databases and Registers; planned databases without a live search are rows; order | 2 |
| 4.3 Names matched; every name in `startingTexts`; Ovid, EBSCO, ProQuest never PubMed; one source, one row | 2 |
| 4.3 Any other name logs as Other with its label; the row closes on that label, case ignored | 2 |
| 4.3 PubMed `saved`, `typed`, `none` | 3 |
| 4.3 PubMed's row when not planned; the count asked once per version, never for a typed text, with the privacy line | 2, 3 |
| 4.3, R7 Both reads again on return, window and refusal; at the press; nothing sent, and why | 3 |
| 4.3 Above 9,999: off, says why, Split and run in parts; no text on the strategy's own dates | 3 (Sources), 6 (workspace) |
| 4.3 Other databases: "Planned · needs its own query", Log a search with the source chosen | 2 |
| 4.3 Both registers always have a row | 2 |
| 4.3 ClinicalTrials.gov panel: whose concepts, and says which | 4 |
| 4.3 "The strategy in Search is different…", Open Search | 3 |
| 4.3 Newest shown, others folded, withdrawn apart, no longer reported as a source, earlier failure said on the parent | 2 |
| 4.3 Row menu: Update (differs, end date), Repeat, add file, correct, withdraw | 5 |
| 4.3 Add files or log a search: four entries | 5 |
| 4.3 Empty Articles list: Run planned searches | 5 |
| 4.4 Any other `tab=search` → Sources with replace, before the section resolves, keeping `searchPanel` | 1 |
| 4.4 Both views stay mounted once seen; paste and log guard moves here | 1 |
| 4.4 Hidden view: shortcuts, panel toggle, header actions off; no dialog over another view, there again on return with what was written | 1 |
| 4.4 Any way back finds the article form; the form's question before a typed one is dropped | 1 |
| 4.4 A hidden view counts as gone for telling how a run ended; focus on return | 1 (paste, register), 3 (row) |
| 4.4 Sources only reads the strategy: never asks about it nor drops it | 1, 7 |
| 4.1 The results pane imports nothing | 6 |
| 4.6 Sources: loading skeleton; empty registers + Add; error Try again; no right: rows without actions; a failed second read keeps the rows | 2, 3, 5 |
| 5 alias map | 2 |
| 5 each `origin` | 3 |
| 5 PRISMA numbers unchanged | 7 (e2e), constraint on `backend` |
| 5 article form survives a view change | 1, 7 |
| 5 hidden Articles ignores its shortcuts | 1 |
| 5 `shell-frame` counts 12 entries | 1 (config), 7 (e2e) |
| 5 docs: `current-strategy.md`, `backend/AGENTS.md`, ROADMAP | 7 |
| 6 Typed text never run directly; the Import menu stays | 3; 1 |
| R6 asked again after a protocol write; R7 stored or frozen version; R8 the comparison in the row's words, and by text at the press | 3; 3, 5; 2 (unchanged lines), 3 |

---

### Task 1: Articles has two views, and old links open Sources

**Files:**
- Create: `frontend/contexts/ViewActiveContext.tsx`, `frontend/components/articles/ArticlesPage.tsx`, `frontend/components/articles/ArticlesPage.test.tsx`, `frontend/test/viewActive.test.tsx`.
- Modify: `components/ui/{dialog,alert-dialog,sheet,popover,dropdown-menu}.tsx`, `hooks/useKeyboardShortcuts.ts`, `hooks/useListKeyboardShortcuts.ts`, `contexts/HeaderActionsContext.tsx`, `pages/ProjectView.tsx`, `components/layout/{sectionViews,sidebarConfig}.ts`, `components/navigation/{SectionViewSwitcher,OldLinks}.tsx`, `hooks/search/{usePanelGuard,usePubmedSearch}.ts`, `lib/protocol/view.ts`, `components/search/SearchSection.tsx`, `components/articles/{ArticlesSplitShell,ExternalSelectionDialog,ReportPicker,FlagOverlapDialog,LinkRelatedReportDialog,ArticlesList}.tsx`, `components/shared/list/{ListFilterPanel,FilterCategoricalField,FilterFacetMultiSelectField}.tsx`, `components/protocol/search/SaveToProtocol.tsx`, `components/search/strategy/StrategyCheckPane.tsx` (address only), `lib/copy/{articles,layout}.ts`.

**Interfaces:**
- Produces `ViewActive: Provider<boolean>` and `useViewActive(): boolean` (default `true`).
- Produces `ArticlesPage({view, articles, sources}: {view: 'articles' | 'sources'; articles: ReactNode; sources: ReactNode})`.
- Produces `sourcesLink(projectId: string): string` (`/projects/<id>?tab=articles&articlesTab=sources`) in `lib/protocol/view.ts`; `oldStrategyLink` becomes `oldSearchLink(params: URLSearchParams): URLSearchParams | null`.
- `ArticlesSplitShell` gains `onRestore(selection: {mode: 'add' | 'edit'; articleId: string | null; view: ArticleSidePanelView}): void`, which `ProjectView` implements by writing the three article params with replace.
- `useSearchWrite` returns `told: boolean` too: how the last run ended was already said by a toast. While `told`, its `error` is `null`.

**Rules:**
- **One rule for a hidden view.** `useKeyboardShortcuts` and `useListKeyboardShortcuts` listen only while `enabled && useViewActive()`. `useFillSlot` writes nothing while inactive and clears what it wrote when it turns inactive; React runs all cleanups of a commit before its effects, so the hidden view never wipes the visible one's slot. `DialogContent`, `AlertDialogContent`, `SheetContent`, `PopoverContent` and `DropdownMenuContent` return `null` while inactive: what is open and typed must therefore live above the content; the inventory below makes it so. A test covers each of the five.
- `ArticlesPage` mounts a view when first seen and keeps it. Each view is its own scroll box (`h-full overflow-y-auto`), hidden with the `hidden` attribute, inside its own `ViewActive`. If Task 7 finds the list's scroll lost in a browser, the box is hidden with `invisible absolute inset-0` instead; then `offsetParent` is no longer null, and `PrumoPdfViewer`'s listener must ask `useViewActive()` too.
- `ProjectView`: `case 'articles'` renders `ArticlesPage` keyed by project; `case 'search'` goes. Its import dialogs stay there, under a `ViewActive` that is false on `tab=articles&articlesTab=sources`. `openArticleEditorAdd` and `openArticleEditorEdit` delete `articlesTab`, so they open the form where it can be seen. The view switcher keeps `articleId`, `articleEditor` and `articleView` in the URL; the sidebar, the drawer and the shortcut drop them, and the next rule covers that. No caller of an Articles link changes.
- **One place holds the article form: `ArticlesSplitShell`.** It already owns `dirty`, the last selection and the discard question. It draws the selection it holds (mode, article, view); the URL's is a request. "Another one" means another mode or article; while shown, a change of `articleView` alone follows the URL as today.

  | Moment | What it does |
  |---|---|
  | its view is hidden | keeps drawing the held one; the URL is not looked at |
  | shown again, the URL names none | writes the held one back with `onRestore`, asks nothing, also for a form without edits |
  | the URL names another one, or none while Articles was already shown; no edits | follows the URL, as today |
  | the same with edits | puts the held one back with `onRestore` and asks the form's own question; **Discard** then goes where the person asked, **Keep** stays |

  Its own moves (select, collapse, dismiss, complete) clear `dirty` first, so they are never asked twice. `pendingAction` gains that third kind. This covers Articles in the sidebar pressed over a typed form, which today drops it in silence, and equally Back and **Add article** inside Articles.
- `sectionViews.articles`: `articles` (default) and `sources`, param `articlesTab`. The switcher's name is `articles.viewsLabel`.
- Sidebar: the `search` item, its `tabIdToLabel` line and `layout.navSources` go. `resolveProjectSection` is unchanged; `oldSearchLink` runs before it.
- `oldSearchLink`: `tab=search&searchTab=strategy` as `place` left it; any other `tab=search` → `tab=articles`, `articlesTab=sources`, without `searchTab`, `articleId`, `articleEditor`, `articleView`; every other parameter, `searchPanel` first of all, and the hash stay. Replace.
- `usePanelGuard`: staying means the same path, section `articles`, and either the Articles view or Sources with the held panel. Its "the URL moved" effect drops nothing and asks nothing when the move changed the view, or when the view shown is Articles; Back inside Sources asks as today. On return to Sources with a held panel and no `searchPanel` in the URL (the person came by the sidebar), the panel is written back with replace. `open` writes `articlesTab=sources`; `close` and `done` only take `searchPanel` away, so a run saved while Articles is shown moves nobody.
- The guard stays the only `useLeaveGuard` under `ArticlesPage`.
- **How a run ended.** `useSearchWrite` already counts a hidden view as away through `visible`, in both of its checks (before and after the refresh); its `visible` becomes `visible && useViewActive()`, so no caller in Sources passes anything. `tell()` sets `told`; the next `mutate` clears it. A told run draws neither `RunEndedAlert`, nor `savedNotStarted`, nor an error in its open panel; what was typed there stays. It covers refused, lost, and saved but not started.
- **Focus after a run.** While hidden the section keeps the id of the row that ended and moves no focus. On return it focuses the row only when `document.activeElement` is `body` (Back, a shortcut), then forgets it; a pressed view tab or sidebar entry keeps the focus.

**Inventory: what is drawn inside the five contents in the two views.** Repeat it on the merged code: `grep -rlE "<(Dialog|AlertDialog|Sheet|Popover|DropdownMenu)Content" frontend/components/{articles,search,shared/list,patterns}`, and look at each child for `useState`, `useForm`, an uncontrolled input or a mutation.

| Component inside a content | Typed state |
|---|---|
| `ExternalSelectionForm` (Record external selection) | **moves**: source, date, note, the preview query and the mutation go to `ExternalSelectionDialog`, reset during render when `open` turns true |
| `ReportPicker` in `FlagOverlapDialog` and `LinkRelatedReportDialog` | **moves**: its search text becomes `query`/`onQueryChange` of the two dialogs, which already hold the rest |
| `FilterCategoricalField`, `FilterFacetMultiSelectField` inside the filter popover | **moves**: which field's list of options is open, and the text that narrows it, go to `ArticlesList` as `{field: string; text: string} \| null`, through optional `optionSearch`/`onOptionSearchChange` of `ListFilterPanel`; other lists pass nothing and stay as they are. The chosen values are already in `ArticlesList` |
| `FilterTextField`, `FilterNumericRangeField`, the sort and columns popover | none: controlled from the list |
| `PubMedImportDialog`, `RISImportDialog`, `ZoteroImportDialog` with its close question, `ArticlesExportDialog`, `ArticleFileUploadDialogNew`, and `ImportSearchFields` in them | none inside: held by the dialog component, above the content |
| `CorrectSearchDialog`, `WithdrawSearchDialog` | none inside: form and mutation above the content |
| `ExternalSelectionSheet` and its question, `ReverseLinkDialog`, the delete questions of the list and of the files, the discard question | nothing typed; what they ask about is above |
| Import menu, row menus of articles and of searches, viewer toolbar menu, `FieldHint` | nothing typed |

- [ ] **Step 1: Failing tests.**
  - `viewActive.test.tsx`: "a hidden view shows no %s, and shows it again" (each of the five, with a text typed in a dialog whose state is above it); "a hidden view hears no shortcut" (both hooks); "a hidden document viewer leaves Ctrl+F alone" (`PrumoPdfViewer` unchanged: stub `offsetParent` as `pdf-viewer/__tests__/search-refocus.test.tsx` does, but `null` under a `hidden` ancestor; shown, the event is prevented; hidden, it is not); "the header holds the visible view's actions through a switch, in both orders"; "without the context everything is on".
  - `ArticlesPage.test.tsx`, through `ProjectView` with MSW:
    - "opens on Articles, and Sources is not mounted until seen" (0 requests to `/searches`).
    - "the article form, the search box, the filter and the selection survive a view change": edit the title, tick two rows, type in the list's search, Sources, back: all as left, no question asked.
    - "%s, from Sources, finds the title as typed": the sidebar's Articles, its G shortcut, the phone drawer, Back; no question, and the URL names the article again.
    - "Articles in the sidebar over a typed form asks the form's question": Keep → the title as typed; Discard → the list without a selection. "without edits it shows the list and asks nothing".
    - "on Sources the shortcuts of Articles do nothing": Ctrl+F, F, Ctrl+A, Ctrl+Shift+B, Escape: focus, selection and panel unchanged on return.
    - "on Sources the panel toggle is gone, and the header has the actions of Sources"; the reverse on return.
    - "a dialog open in one view never stands over the other": open the delete question of Articles, `history.back()` to Sources, no `alertdialog`; forward, it is there. The same for a correction in Sources, with its typed date kept.
    - "the external selection keeps its source, date and note": tick two rows, open it, type, `history.back()` to Sources (no dialog), forward (open, all three as typed); closed and opened again it is empty. "the report search and the filter's option search keep their text" the same way.
    - "a pasted query stays through a view change and asks nothing" (back by the view tab and by the sidebar); "leaving the page with it asks once"; "Back inside Sources asks, and Keep editing keeps the panel".
    - "the article form's question and the leave question never stand together": both dirty, then the sidebar's Screening: one dialog.
    - "Add article from another section opens Articles, not Sources".
    - "articles imported in Sources are in the list on return" (passes without new code: point 12).
  - `RunEndedToast.test.tsx`, for paste and register, each refused, lost, and saved but not started: "%s, %s, while Articles is shown: one toast, and nothing on return"; "back before the answer: said in the view, no toast"; "told, then on to Screening: no second toast". Its present cases, which leave the page, stay.
  - `RunOutlivesPanel.test.tsx`: "a run saved while Articles is shown moves nobody" (the address stays on Articles, no toast); "its row takes the focus on return by Back"; "it does not take it from the view tab".
  - `lib/protocol/view.test.ts`: table for `oldSearchLink` (strategy; bare; `searchPanel=paste|log|register`; a leftover `articleId`; unknown `searchTab`; not `tab=search` → `null`).
- [ ] **Step 2: Change the existing tests.** `sidebarConfig.test.ts` (entries, labels, the count), `ProjectSidebar.test`, `MobileSidebar.test`, `sectionViews.wide.test` (`'search'` leaves, `'articles'` stays), `projectSectionNav.test`, `projectSection.test` (`search` is unknown → Articles), `SectionViewSwitcher.test`, `Breadcrumb.test`, `Topbar.headerActions.test` (Articles joins the sections with views), the tests of `ArticlesSplitShell`, `ExternalSelectionDialog` and `ReportPicker` (new props), `ProjectView.{articleEditor,overview,importFocus,states}.test`. In `searchHarness.tsx`: `LIST_PATH` = `/projects/p1?tab=articles&articlesTab=sources`; `Shell` mounts `ArticlesPage` for `tab=articles` with a small text box as its Articles view, and its "Sources view" button uses the new address. Then the files that spell the address or test `tab === 'search'`: `SearchSection`, `PastePubmedPanel` (line 670), `LogSearchPanel` (`LOG_PATH`), `RegisterPanel`, `RegisterPanelOrder`, `RunEndedToast`, `RunOutlivesPanel`, `SourcesLeave`, `StrategyView`, `StrategyNotSaved`, `StrategyOutOfSight` (line 116), `StrategyCheckPane`, `ReusedSources`, `protocolSearchView`, `saveToProtocol`. Only addresses and the names of the shell change in them.
- [ ] **Step 3: Run red.** `npm run test:run -- viewActive ArticlesPage lib/protocol/view RunEndedToast RunOutlivesPanel`. Expected: cannot resolve `@/contexts/ViewActiveContext` and `ArticlesPage`; `oldSearchLink is not a function`; no toast while Articles is shown.
- [ ] **Step 4: Implement. Run green: the whole suite**, `npm run test:run`. `grep -rnE "tab=search" frontend --include='*.ts*'` finds only `view.ts`, its test, `OldLinks` tests and e2e.
- [ ] **Step 5: Gates and commit** `feat(articles): Articles and Sources are two views of one page`.

### Task 2: One row per source, planned or searched

**Files:**
- Create: `frontend/lib/search/sourceNames.ts` + `sourceNames.test.ts`, `lib/search/sourceGroups.ts` + `sourceGroups.test.ts`, `components/search/SourceList.tsx`, `components/search/SourceRow.tsx`, `frontend/test/components/sourcesRows.test.tsx`.
- Modify: `hooks/protocol/useProtocolQuery.ts`, `lib/query-keys/protocol.ts`, `components/search/{SearchSection,SearchListRow}.tsx`, `lib/copy/{search,register}.ts`, `test/helpers/searchHarness.tsx`.
- Delete: `components/search/SearchList.tsx`, `components/search/RegisterOffers.tsx`.

**Interfaces:**
- `sourceOfName(name: string): {source: SearchSource; label: string | null}`: `label` is the trimmed name when `source` is `other`, else `null`.
- `sourceGroups(searches: SearchRow[], databases: string[], pubmed: boolean): {databases: SourceGroup[]; registers: SourceGroup[]}`, `pubmed` = show PubMed's row even when not planned.
- `interface SourceGroup {key: string; source: SearchSource; label: string | null; planned: boolean; newest: SearchRow | null; others: SearchRow[]; withdrawn: SearchRow[]; earlierUnfinished: boolean; state: 'action' | 'planned' | 'done' | 'withdrawn'}`. `state` is `planned` for any row that waits for a first live run; `planned: false` there reads "Not searched".
- `useSourcesQuery(projectId: string, enabled: boolean): SourcesRead` beside `useProtocolQuery`, sharing its fetch and retry, with `interface SourcesRead {read: ProtocolQueryRead | null; answered: boolean; missing: boolean; error: Error | null; reload(): Promise<unknown>}`. `answered` = at least one answer, a 404 included; it never turns false again. `missing` = 404, which is no `error`. `error` = the last read failed; `read` keeps the earlier answer.
- Its options are exported as `sourcesQueryOptions(projectId)`: key from the new factory `protocolKeys.sourcesQuery(projectId)` = `[...protocolKeys.searchQueries(projectId), 'sources'] as const` in `lib/query-keys/protocol.ts` (the gate refuses a literal `queryKey: [` in a hook), `staleTime: 0`, `refetchOnMount: 'always'`, `refetchOnWindowFocus: false`. When it is read again on return is Task 3.

**Rules:**
- **Names.** Lower case, every character but letters and digits dropped, then an exact look-up; no "contains", no distance. PubMed: `pubmed`, `medline`, `medlinepubmed`, `pubmedmedline`, `medlineviapubmed`. Embase: `embase`, `embasecom`. CENTRAL: `cochrane`, `cochranelibrary`, `central`, `cochranecentral`, `cochranecentralregisterofcontrolledtrials`, `cochranecentralregisterofcontrolledtrialscentral`. WoS: `webofscience`, `webofsciencecorecollection`, `wos`. `scopus`; `lilacs`; `clinicaltrialsgov`, `clinicaltrials`; `ictrp`, `whoictrp`. A name with `ovid`, `ebsco` or `proquest` never reaches the table: it is Other with its own label.
- A planned Other row closes when a live search has `source: 'other'` and the same label, trimmed, case ignored, whatever its kind. A search whose source is known closes that source's row only.
- A planned register name goes to that register's row. ClinicalTrials.gov and WHO ICTRP always have a row.
- `SearchListRow` keeps its lines, its details and its writes; its root becomes a `div`, the list item is `SourceRow`'s. Folded runs and withdrawn runs are two `Collapsible`s, each a list of `SearchListRow`. A withdrawn-only planned source shows its planned row with the withdrawn ones under it. The fold that holds the search which must take the focus opens itself.
- A planned row: name, state words, one `outline` action for who may review. **Log a search** resets the log form to the source; for Other also the label, kind database. PubMed's row in this task has its words and **Paste a PubMed query**; Task 3 replaces that action.
- The ClinicalTrials.gov row, searched or not, has **Search ClinicalTrials.gov**, which opens the panel and carries `data-offer-register`, the panel's `fallbackFocus` until Task 5. WHO ICTRP has **Log a search**.
- **Names for a screen reader.** Many rows have a button of the same name. Each row action, row menu, **Show the query** and fold trigger has `aria-describedby` on the name of its source, and on the date too for a run. Each list of folded or withdrawn runs is labelled by its fold trigger, which has `aria-expanded`.
- States: skeleton while the list is unread; a failed list read → `ErrorState` with Try again; no right → rows and words without actions, and `readOnly`. Rows never wait for the resolver: planned ones join when it answers. No search and nothing planned: `emptyTitle`, `emptyBody`, then the registers.
- After **Withdraw** the focus goes to the row, as today, whose fold is now open.

- [ ] **Step 1: Failing tests.**
  - `sourceNames.test.ts`: "every name the protocol suggests" enumerates `startingTexts('protocol_metadata.databases', type)` over every review type and compares with a written table (MEDLINE (via PubMed) → pubmed; Embase; Scopus; Web of Science Core Collection → wos; the CENTRAL full name → central; IEEE Xplore, CINAHL, APA PsycInfo → other with their label), and fails on a name missing in the table; "case, punctuation and spaces are ignored" (`pub med`, `MEDLINE/PubMed`, `EMBASE.com`, `Cochrane library`); "a vendor's name is never PubMed" (`MEDLINE (Ovid)`, `Ovid MEDLINE`, `PubMed via EBSCO`, `MEDLINE ProQuest` → other, own label); "it never guesses" (`PubMed Central`, `Embase Classic`, `Medline Plus`, `CENTRAL Asia Index`, `""`).
  - `sourceGroups.test.ts`: "MEDLINE and PubMed in the protocol make one row"; "action, planned, done, withdrawn only, in that order"; "newest by date, then the server's order"; "a withdrawn run is in no count and a source with only that is planned again"; "a zero result closes the row"; "an Other row closes by its label, case ignored"; "an earlier failed run is said, a failed newest one is not said twice"; "an import under way is not an action"; "both registers are always there"; "every row given is in exactly one place" (random list of 40).
  - `sourcesRows.test.tsx`: "planned databases show with their words and action"; "Log a search opens the form with %s chosen" (Embase; ICTRP; IEEE Xplore as Other with its label); "2 other runs fold, and the words say they are counted"; "withdrawn runs are said to be no longer reported as a source"; "a run saved with an older date opens its fold and takes the focus"; "the ClinicalTrials.gov row has its button, searched or not"; "two planned rows: each Log a search is described by its own source"; "both folds say whether they are open, and name their list"; "a viewer reads the rows without an action"; "without the route the list works and nothing is planned"; "while the resolver fails the searches stay on screen".
- [ ] **Step 2: Change existing tests.** `SearchSection.test`: "shows skeleton rows, then both groups, newest first", "says there is no search yet", "an empty project offers Build a search, and ?tab=search opens Sources", "with a strategy and no search it opens Search, and says that nothing was run" (PubMed has a row then), "dates the last search of a source on its newest live row only", "a withdrawn search is struck…", the five of "the registers offered in Sources" (rows now; the ICTRP row stays after a search, with its run) and the focus tests (`OFFER`, `LOG_OFFER`); `ChangeSearch` "asks first, then strikes the row and keeps the focus on it" and "returns the focus to the menu of a row that moved to the other group".
- [ ] **Step 3: Run red.** `npm run test:run -- sourceNames sourceGroups sourcesRows`. Expected: modules not found.
- [ ] **Step 4: Implement. Run green** with `SearchSection ChangeSearch LogSearchPanel RegisterPanel`. `register.ictrpName`, `offerRegister` and `offerIctrp` stay in use; `register.offerLog` goes if `logThis` replaced it.
- [ ] **Step 5: Gates and commit** `feat(search): Sources shows one row per source, planned ones included`.

### Task 3: PubMed's row runs the protocol's query

**Files:**
- Create: `frontend/components/search/PubmedPlan.tsx`, `frontend/lib/search/queryOnOffer.ts`, `frontend/hooks/search/useSourceCheck.ts`, `frontend/hooks/search/useFreshSources.ts`, `frontend/test/components/sourcesPubmed.test.tsx`, `frontend/test/components/sourcesFresh.test.tsx`.
- Modify: `components/search/{SourceRow,SearchSection,PastePubmedPanel}.tsx`, `hooks/search/{usePubmedSearch,useSearches}.ts`, `lib/search/searchErrors.ts`, `lib/query-keys/screening.ts`, `lib/copy/search.ts`.

**Interfaces:**
- `interface QueryOnOffer {from: 'protocol' | 'working'; query: string; version: number; savedAt: string | null}`; `queryOnOffer(read: ProtocolQueryRead | null, working: StrategyRead | null): QueryOnOffer | null`, in `lib/search/queryOnOffer.ts`: `saved` → the protocol's, else the working strategy's, else `null`.
- `useSourceCheck(projectId: string, offer: QueryOnOffer | null, enabled: boolean): {result: PubmedCheckRead | undefined; checking: boolean; error: Error | null; checkAgain(): void}`; key `screeningKeys.sourceCheck(projectId, from, version, savedAt)`, `staleTime` and `gcTime: Infinity`, no retry; `result` is `undefined` unless the answer's own text equals `offer.query`.
- `useFreshSources(projectId: string): {sources: SourcesRead; searches: <what useSearches returns>; state: 'asking' | 'fresh' | 'failed'; ask(): void}`. The section reads both only through it. `useSearches` exports its options as `searchesQueryOptions(projectId)`.
- `readAgain(client: QueryClient, projectId: string): Promise<{read: ProtocolQueryRead | null; searches: SearchRow[]} | {unread: SourcesUnread}>`, a plain function in the same file: for both keys `cancelQueries`, then `fetchQuery` with `staleTime: 0`, so no answer older than the press is used. A 404 of the resolver gives `read: null`; after any other failure it waits for both and says which failed: `SourcesUnread = 'protocol' | 'searches' | 'both'`.
- The variables of `useRunPubmedQuery` gain `checked?: {seen: string[]; working: StrategyRead | null}`; `seen` = ids of the live PubMed runs on screen. `class RunNotSent extends Error {reason: 'query' | 'ran' | {unread: SourcesUnread}}`, which `searchErrorMessage` turns into `protocolChanged`, `ranMeanwhile`, or the sentence of `sourcesUnreadMessage`, which names only what could not be read.
- `PastePubmedPanel` gains `note?: string`, a line above the box.
- `Box` in `SearchSection` becomes `{text, seed, load, note: string | null}`.

**Rules:**
- **When both are read again.** `ask()` reads both; `state` is `asking` until both have answered, `failed` while the last read of either failed, else `fresh`. It runs on mount, when `useViewActive()` turns true (`asking` from that same render, so no frame shows Run on), when `focusManager` says focused while the view is shown, and after a run of the row that was refused or lost. State follows `ask`, not `isFetching`: the polling turns nothing off. A list that could not be read after a saved run is `failed`, because `invalidateScreening` resolves even then.
- **The press.** With `checked`, the write of `useRunPubmedQuery` first calls `readAgain` (an `unread` answer → `RunNotSent({unread})`), then compares: `queryOnOffer(fresh.read, working)` is `null` or its text is not `sameQuery` as the one pressed → `'query'`; a live PubMed run whose id is not in `seen` → `'ran'`; else it posts the pressed text with the fresh offer's version. All of it is inside the mutation, so the single-flight guard, the busy state and the toast while away hold for it as they are.
- The section holds one more `useRunPubmedQuery(projectId)`, `planRun`, in `heldRuns`, so how it ended is told as for the others (Task 1: one toast while hidden). It calls `planRun.mutate({query: offer.query, strategyVersion: offer.version, checked})` and never `keepRefusedQuery`: the protocol keeps its text.
- Run is on only when: `state` is `fresh`, the check of this offer answered, count ≤ limit, no PubMed run is busy (`planRun` or `pasteRun`), and for `working` the strategy has nothing unsaved. Otherwise it is `aria-disabled` with its reason beside it, by `aria-describedby`.
- `runLabel(count, running)` gives the words, zero included. Run is the filled button; every other action of the row is `outline`.
- `working` always carries `workingNotSaved`. With unsaved changes: `workingUnsaved` and **Open Search**.
- `typed`: `typedByHand`, **Check it as a PubMed query** opens the box with `protocol_text` as text and seed and checks nothing by itself. No check of a typed text is sent.
- Above the limit: `tooMany`, and **Split and run in parts** opens the box with the query and `note` = `tooManySplit`.
- `STRATEGY_CHANGED` → `ask()`, the strategy read again, and `protocolChanged`. `SEARCH_TOO_LARGE` at the run → the over-limit words with that count.
- **What a press said** is kept by the section, not by the planned part of the row, because after `'ran'` the row is no longer planned: it stands in PubMed's row until the next press or the next saved run. When Run is gone after it, the focus goes to that row. `sourcesUnread` has **Try again** = `ask()`; it never runs.
- **Spoken.** PubMed's row has one `role="status"`, mounted from the start, that holds checking, the count, a count that failed, the limit and why nothing was sent. A run that the server refused, or whose answer was lost, is `role="alert"`.
- "The strategy in Search is different…" stands once above the groups when `searchState(read, working.query_text) === 'different'`, with **Open Search** through the guarded navigation. Readers without a right see the line too.
- `failed`: `sourcesUnread`, Try again, no run; the rows stay. With no earlier answer of the resolver there is no "different" line either. 404: `queryOnOffer(null, working)`.

- [ ] **Step 1: Failing tests** in `sourcesPubmed.test.tsx`:
  - "saved: the count, then one run of the protocol's query": check gets the resolver's text; Run and import 812 records → body `{query_text, strategy_version, searched_on}` equal to the resolver's, though the working strategy differs; the new row has the focus.
  - "typed: said, checked only on a press, never run directly"; "typed with a working strategy offers it, and says it is not in the protocol yet".
  - "none: runs the working strategy with its version"; "none without a strategy offers Build a search and asks PubMed nothing".
  - "a working strategy with unsaved changes is not run, and stays as it was": the draft store is equal before and after.
  - "above 9,999 the run is off, says why, and Split opens the box with the query and the advice"; the page has no "limit of dates in place".
  - "a refused run for a changed strategy asks again and says nothing was run".
  - "while a pasted run is busy the row's is off".
  - "the count failed: Check again, no run"; "a reviewer without a manager's right can run"; "a viewer sends no check"; "the same version is counted once, through a return and a window focus"; "the line on what is sent stands under the row".
  - "the status is there before the count, and says it once"; "a refused run is an alert".
  - "hidden, or with a live PubMed run, nothing is checked".
  - "nothing of the query is in a query key, the URL or storage": every key of the query cache as JSON.
  - "the strategy in Search is different, and Open Search leads to it"; "equal but for line breaks at the ends says nothing".
  - "PubMed not planned, with a strategy: the row is there"; "the route missing: the working strategy with its version".

  In `sourcesFresh.test.tsx` (every "nothing is sent" counts 0 requests to the run route):
  - "on %s both are asked again, and Run is off until both have answered" (return from Articles; window focus by `focusManager.setFocused`; a refused run), holding first the resolver's answer, then the list's.
  - "a colleague ran PubMed while Articles was shown: on return no run is offered".
  - "a colleague ran it between the read and the press: nothing is sent, the row shows that run and says why".
  - "the protocol was saved meanwhile: nothing is sent, and the row says why": then the new count, and the new version in the body of the next press. "the same text under a newer version runs, with the newer version".
  - "the run was saved but the list could not be read again: Run stays off until it is read"; "the same after a lost answer".
  - "the %s cannot be read at the press: nothing is sent, Try again reads both and runs nothing" (protocol; searches).
  - "two presses in one tick make one run" (one read of each, one run).
  - "polling another import turns nothing off".
- [ ] **Step 2: Run red.** `npm run test:run -- sourcesPubmed sourcesFresh`. Expected: no button "Run and import 812 records".
- [ ] **Step 3: Implement. Run green** with `sourcesRows SearchSection PastePubmedPanel RunEndedToast RunOutlivesPanel`; the last two gain the row's run as one more kind in their tables, the cases of Task 1 while Articles is shown included (refused, lost, saved but not started, saved).
- [ ] **Step 4: Gates and commit** `feat(search): run the protocol's query from Sources`.

### Task 4: The register panel searches the concepts of the protocol

**Files:**
- Create: `frontend/lib/search/registerReading.ts`, `frontend/test/components/registerOrigin.test.tsx`.
- Modify: `components/search/{RegisterPanel,SearchSection}.tsx`, `lib/copy/register.ts`.

**Interfaces:** `registerReading(sources: SourcesRead, state: 'asking' | 'fresh' | 'failed', working: StrategyReading, ask: () => void): {reading: StrategyReading; from: 'protocol' | 'working'; held: boolean}`, with `SourcesRead` of Task 2 and `state`, `ask` of `useFreshSources` (Task 3). `held` = Check and Run are off. For `saved` with a document: `document` and `saved.row_version` = `strategy_version` of the resolver, `unsaved: false`, `reload` = `ask` and the strategy's own. Else the working reading as it is. `RegisterPanel` gains `from` and `held`.

**Rules:**
- The panel says `fromProtocol` or `fromWorking` under its title, for as long as there is a document.
- **Write the full words in Search** and **Build a search** lead to Search, as today.
- The ticks and the check live in `ConceptSearch`, which the skeleton and the error unmount. So the skeleton shows only while `!sources.answered`, and the read error with Try again only when there is an `error` and no earlier answer; then nothing is sent.
- With an earlier answer the panel and its ticks stay whatever happens. While `state` is `asking` or `failed`, `held` turns Check and Run off; `failed` also says `sourcesUnread` with Try again.
- When it answers another version with the panel open, today's rule applies: read again, result outdated, ticks kept.
- A `saved` document in text mode shows today's `needsConcepts`.

- [ ] **Step 1: Failing tests:** "saved: the concepts of the protocol, its version in the check and the run, and says so"; "saved, with an unsaved strategy in Search: Check stays open"; "typed or none: the strategy in Search, and says so"; "the resolver answers late: a skeleton, no concept shown twice"; "the resolver fails: Try again, nothing sent"; "a saved text strategy needs concepts"; "a protocol saved meanwhile outdates the result and keeps the ticks"; "a tick outlives a window focus, %s" (the second read answers; it fails: Check and Run off, Try again).
- [ ] **Step 2: Run red.** `npm run test:run -- registerOrigin`. Expected: "Concepts of the strategy saved in the protocol." not found.
- [ ] **Step 3: Implement. Run green** with `RegisterPanel RegisterPanelOrder`: both unchanged but for the harness serving `origin: 'none'`.
- [ ] **Step 4: Gates and commit** `feat(search): the register panel uses the strategy of the protocol`.

### Task 5: Update, repeat, and one place to add

**Files:**
- Create: `frontend/lib/search/updateNotes.ts` + `updateNotes.test.ts`, `components/search/AddSearchMenu.tsx`, `frontend/test/components/sourcesMenus.test.tsx`.
- Modify: `components/search/{SearchListRow,SourceRow,SearchSection,PastePubmedPanel}.tsx`, `components/articles/{ProjectEntryActions,ArticlesList}.tsx`, `pages/ProjectView.tsx`, `lib/copy/{search,articles}.ts`.

**Interfaces:**
- `updateNotes(offer: QueryOnOffer, document: StrategyDocument | null, last: SearchRow, today: string): string[]`.
- `Box` gains `version: number | null`; `note` becomes `notes: string[]`.
- `RowActions` gains `onUpdate?: (row: SearchRow) => void`; `onRunAgain` stays and is *Repeat the exact query*.
- `AddSearchMenu({onImport, onPaste, onLog, onRegister})`, in the header slot. Its trigger has `data-add-search`.
- `ProjectEntryActions` gains `onRunPlanned?: () => void`.

**Rules:**
- **Row menu**, in this order, each only when allowed: Update search (newest live run of PubMed with a query on offer, or of ClinicalTrials.gov), Repeat the exact query (PubMed with a stored text), Add file, Log it again, Correct, Withdraw. The first four need the right to review, the last two `can_change`, as today; a withdrawn run keeps Repeat and Log it again. **Try again** of a failed import stays a button on the row. The menu is absent when empty; it keeps the description by source and date of Task 2. `runAgain` goes from the copy.
- Update opens the box with `text = seed = offer.query`, `version = offer.version` and the notes. The run sends `version`, and `checked` of Task 3, only while `text === seed`: an unedited Update is the query on offer, so its press reads both again too, and a `RunNotSent` is said in the box, which stays open. Edited text sends neither. `workingNotSaved` is the first note when the offer is `working`.
- When the offer changes while such a box is open and unedited: `updateStale`, and its Run is off. It is also off while `state` is not `fresh`. Refused text of a run that had a version is not kept for the box.
- `updateDiffers`: `!sameQuery(offer.query, last.query_text)`. `updateEnds`: `document.limits.dates.to_date`, a full date, is before `today` (`localToday()`). It is said with `formatCalendarDate`. Nothing changes the date.
- **Add files or log a search**: one `outline` button in the header, folded to its icon below `46.25rem` with its name `sr-only`. Entries: Import files, Paste a PubMed query, Log a search I already ran, Search ClinicalTrials.gov. Import files opens the section's `RISImportDialog` without `forSearch`: the dialog asks for the source as it does in Articles.
- A menu item that opens a panel or a dialog stops Radix from giving the focus back to the trigger. The panels' `fallbackFocus` is the header's `[data-add-search]`; `data-offer-register` goes.
- The empty state of Sources keeps its title, its body and **Build a search**; its Paste and Log buttons go.
- **Run planned searches** in the empty Articles list opens Sources and starts nothing. It shows when the resolver returns at least one database and the person may edit articles; the resolver is asked there only while the list is empty. `outline`; Import references stays the filled one. The Overview does not pass it.

- [ ] **Step 1: Failing tests.**
  - `updateNotes.test.ts`: table: same query; line break at the end; other query; `to_date` yesterday, today, tomorrow, absent; no document; no `query_text`.
  - `sourcesMenus.test.tsx`: "Update search opens the protocol's query with its notes, and runs it with its version"; "edited, it runs without a version"; "the protocol changed under the open box: Run is off, and says so"; "a colleague updated it meanwhile: the unedited box sends nothing and says why"; "Repeat the exact query opens the stored text, unchecked, and sends no version"; "Update search of a register opens its panel"; "the menu by role and kind" (table: own logged row, another's, run here, withdrawn, viewer); "Add: each entry opens its panel or dialog, which takes the focus, and closing returns it to Add"; "Import files asks for the source and the new search is in its row"; "Add asks before it replaces unsaved text"; "the empty Articles list opens Sources, and no run starts"; "nothing planned, or a viewer: no such button"; "a list with articles asks nothing of the protocol".
- [ ] **Step 2: Change existing tests.** `SearchSection.test` "offers Add file and Log it again where they apply" and "a register row has no Run again on PubMed" (through the menu); `PastePubmedPanel.test` "the empty state offers to paste a query, once: the header does with a list", "Run again opens the panel…", "Run again asks before…", "returns to %s on closing", "returns the focus to the header button…", the row "with the unedited text of Run again, which closing drops"; `LogSearchPanel.test` "the empty state offers to log a search, once: the header does with a list", "Log it again" and "gives the focus back to the row's Add file, or to the row…" (the row's menu now); `ChangeSearch` "is absent when…", "offers only Withdraw for a search run here"; `ProjectEntryActions.test`, `ArticlesList.*.test` (empty state). Before each label: `grep -rnE "Run again|Log it again|Add file" frontend/e2e frontend/test frontend/components --include='*.ts*'`.
- [ ] **Step 3: Run red.** `npm run test:run -- updateNotes sourcesMenus`. Expected: module not found; no menu item "Update search".
- [ ] **Step 4: Implement. Run green: the whole suite.** `grep -rn "data-offer-register" frontend` finds nothing.
- [ ] **Step 5: Gates and commit** `feat(search): update or repeat a search, and add one, from one place`.

### Task 6: The workspace imports nothing

**Files:**
- Modify: `components/search/strategy/{StrategyCheckPane,StrategyView}.tsx`, `components/protocol/search/{ProtocolSearchView,SaveToProtocol}.tsx` (what the run fed), `hooks/search/usePubmedSearch.ts`, `lib/search/searchErrors.ts`, `lib/copy/{strategy,protocolSearch}.ts`.

**Rules:**
- The pane loses Run, its reasons, its outcome and "Search saved"; `StrategyView` loses the held run, and **Start over** waits for no run. The pane still checks, counts, shows records.
- Over the limit the pane says `strategy.overLimit` and gives no advice on dates.
- `strategy.sentToPubmed` becomes "Checking or showing records sends this text to PubMed, at the U.S. National Library of Medicine. Your name and e-mail are not sent."
- **Save to protocol** is the one filled button of the view, for a manager. For a reviewer the view has none.
- Dead after this, deleted here: `splitAdvice`, the `split` argument of `searchErrorMessage` when no caller is left, `runErrorMessage`, the `why` and `visible` options of `useRunPubmedQuery`, the `visible` option of `useSearchWrite` (only `StrategyView` gave it; `useViewActive()` stays), `strategy.{tooManySplitBlocks, tooManySplitDated, runClosedUnchecked}`, `protocolSearch.searchSaved`, props that only fed Run. `goToSources` stays for the after-save line. `strategy.runClosedUnsaved` stays (`SuggestTerms`, `KnownArticles`), and so does `strategy.changedBeforeRun` (`searchErrorMessage` for `STRATEGY_CHANGED`: the paste box, the register panel, the toast). Trust knip and `check_copy_keys.py` over this list; `grep -rn` each name before deleting.

- [ ] **Step 1: Failing test** in `StrategyCheckPane.test`: "the pane checks and shows records, and offers no run" (manager and reviewer: no button /^Run/ in the view; 0 requests to `/searches/pubmed`); "above 9,999 it says where to run it in parts, and says nothing of dates".
- [ ] **Step 2: Change existing tests.** Delete, because the behaviour is gone and Task 3 has its own: `StrategyCheckPane` "Run is closed while an edit is not saved or not checked", "Run sends the version, stays in the view and says Search saved", "a run whose import did not start…", "Run is closed while the query box has a text that was not saved", "two presses make one run", "a lost answer says the search may have been saved", "a strategy changed meanwhile…", "a refusal that arrives after an edit…", "an edit during a run keeps its outcome…", "a run stays busy, and Start over closed…", "a run refused as too large says the same of a strategy in blocks", the two of "with a limit of dates in place…", "a run refused with %i…", "a refused run is not left…"; `protocolSearchView` "a run stays in the view and keeps a title edit…"; the first `describe` of `StrategyOutOfSight` ("a run from Search that ends while another view of the protocol is on screen"; the second stays); the `strategy` kind of `RunEndedToast` and its "of the Strategy view is never put in the paste box". `RunOutlivesPanel` has no strategy case. Keep with a change: `SearchSection` "a run, an edit and a save: Sources says its query differs" and "after Use the other version…" (kept, with the run pressed in Sources). Rewrite: "above 9,999 the count is shown and Run is closed…"; "a strategy in blocks is titled by its concepts, and split by a limit of dates" (its heading only); "the PubMed notice names showing records" (of `titles`; the new `sentToPubmed`); `saveToProtocol` "a reviewer reads who saves; the run is then the filled button" → "a reviewer reads who saves", and "the header's Save is outline while Save to protocol shows, and filled in the document" (without its assert on Run); `StrategyNotSaved` "half a reused source asks before leaving, and stops neither the save nor the run" and "a half-typed term…" (the save only); `components/protocol/__tests__/protocolState.test.tsx` (line 198 waits for /^Run and import/: wait for the count) and `protocolSearchStates.test.tsx` (line 75: Run leaves the list of buttons); `test/searchMutations.test.tsx` and `lib/search/searchErrors.test.ts` for the removed arguments; the "no Run button" asserts of `titles` go with the button.
- [ ] **Step 3: Run red.** `npm run test:run -- StrategyCheckPane`. Expected: a button "Run and import…" is found where none is expected.
- [ ] **Step 4: Implement. Run green: the whole suite.** `grep -rnE "tooManySplit(Blocks|Dated)|splitAdvice|runClosedUnchecked" frontend` finds nothing.
- [ ] **Step 5: Gates and commit** `refactor(search): the strategy view no longer runs a search`.

### Task 7: End to end, docs, and the browser

**Files:**
- Modify: `frontend/e2e/flows/{search-planning.ui,shell-frame.ui}.e2e.ts`, `frontend/e2e/_fixtures/pubmed-route.ts`; `docs/reference/current-strategy.md`, `docs/reference/deployment.md`, `docs/ROADMAP.md`, `docs/superpowers/design-system/sidebar-and-panels.md`, `backend/AGENTS.md`.

- [ ] **Step 1: The flow** `search-planning.ui.e2e.ts`. PubMed is stubbed at the API by `pubmedRoute`, whose run answer also puts the new row in the list it serves; the strategy, the protocol and the resolver are real.
  - "build, save to protocol, run from Sources" grows from "build, save to protocol, and the start box is still offered": after the save, **Go to Sources** → PubMed is planned, Embase "Planned · needs its own query" → **Run and import 812 records** (`pubmedRoute` with `{count: 812}`) → `runs` has one body with the protocol's `query_text` and `strategy_version` → change a term in Search → Sources: the "different" line.
  - "two logged searches fold, and PRISMA counts the same": log two Embase searches through the API, read the identified numbers on PRISMA, open Sources: "1 other run, also counted in PRISMA"; PRISMA again: the same numbers. Withdraw one: Sources says "1 withdrawn run, no longer reported as a source", and PRISMA has one search fewer.
  - "the article form and the list stay through Sources": 40 articles, the list scrolled to 200, title edited; Sources; back: title, scroll 200, search text; Ctrl+F on Sources focuses nothing of Articles. (Scroll lost → the fallback of Task 1, with its line on the viewer.) Once more back by the sidebar's Articles: the title as typed.
  - "old links" takes over the second half of "the old link opens Search", which today expects `tab=search` to stay in the address: `?tab=search`, `&searchPanel=paste|log|register`, `&searchTab=strategy`; Back does not return to the old address.
  - "a viewer reads Sources": rows without actions, no check sent.
  - "a run stays, and Go to Sources asks about a title edit" loses its run: "Go to Sources asks about a title edit". "a viewer reads" of the Search view stays.
  - Each test ends with the checks of the flow today: console clean, no term in `page.url()`, `localStorage`, `sessionStorage`.
- [ ] **Step 2: Existing flows.** `shell-frame`: `["Sources", "search"]` leaves `SECTIONS`; `toHaveLength(13)` → 12, comment "Seven sections and the five parts of the protocol"; `["articles", ""]` joins the list of "the bar holds its controls at each width, with the views…"; "the views start at one place" gains Articles and Sources. Must pass unchanged, and are run: `projects`, `articles`, `articles-side-panel.ui`, `screening.ui`, `pdf-viewer-page-sync.ui`, `protocol*`. If "the header folds…" or a target test fails because Articles now has views, the bar is fixed, not the test.
- [ ] **Step 3: Run.** `npm run test:e2e:local -- flows/search-planning flows/shell-frame flows/articles flows/projects flows/screening flows/pdf-viewer-page-sync flows/protocol` (with `flows/`: a bare `search-planning` also matches the path of a worktree of that name and selects every test). Expected: all pass. A failure of the app is fixed in the owning task's files with a unit test first.
- [ ] **Step 4: Docs.**
  - `current-strategy.md`, "The protocol's query": who reads it (the Search view, the protocol's Searches section, Sources, the searches list), and that a PubMed run is started only from Sources, with the version the resolver returned; no code matches the text by itself.
  - `backend/AGENTS.md`, after the sentence on `search.protocol_query`: "Nothing else decides which query is the protocol's; a PubMed run takes a version through `runnable`." Keep it to that line; repeat nothing already there.
  - ROADMAP: the line on the search of further databases already says that PubMed and ClinicalTrials.gov are searched in prumo; there and at direct search, add that the other planned databases show in Articles > Sources and are logged there with their files.
  - `deployment.md` `NCBI_EMAIL`: "Required for Search and Sources" (today "the Search section"). `sidebar-and-panels.md`: the sentence on "the section Sources, outside the group" goes; Articles has the views Articles and Sources.
  - Run `bash scripts/docs/check-frontmatter.sh`. Expected: "Frontmatter check passed for all tracked docs."
- [ ] **Step 5: Browser check** with the `design-review` skill, a screenshot of each: Sources empty, planned (each `origin`, over the limit), done with folds, failed; menus; register panel; paste box with notes; empty Articles list.

  | Where | Look at |
  |---|---|
  | desktop 1440 | one filled button; state words aligned; a long Other label is cut with its full name in a title |
  | 1024, sidebar open | views and Add fit the bar; the article panel is as left after Sources |
  | 390 | rows as cards, no sideways scroll, targets 44 px, views as a menu, Add folded to its icon |
  | dark | muted text, reasons, folds |
  | keyboard | views → Add → rows; fold with Enter; menu → panel → Close → focus back; no Articles shortcut on Sources |
  | reader (VoiceOver) | why Run is off is read with the button; the new count spoken once; why nothing was sent is spoken; two Log a search buttons are told apart |
  | reviewer | runs and logs, "A manager saves it in Search." |
  | viewer | everything readable, no action, no request to the check route |

- [ ] **Step 6: Gates**, `npm run test:run`, `git diff --stat origin/dev -- backend` shows only `backend/AGENTS.md`, and **commit** `test(search): run the protocol's query from Sources, end to end`. The PR text says: no migration, no route, either order of deploy, PubMed never asked in a test, and that Sources asks PubMed for a count when it opens.
