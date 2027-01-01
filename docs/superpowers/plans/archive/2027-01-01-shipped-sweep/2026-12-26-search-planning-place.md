---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-27
---

# Search in Planning (slice `place`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1182.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The search strategy is written in Planning & Protocol > Search, and a manager saves it to the protocol from there.

**Architecture:** The protocol page gets a third view, which mounts the existing strategy workspace unchanged inside its own scroll pane. The page owns the strategy draft, the only leave guard, and one new write (`saveSearch`) beside its other operations. What decides (which view, old links, who asks on leaving, where a field is) is pure and table-tested. Review's entry becomes Sources, which only reads the strategy.

**Tech Stack:** React 19 with React Compiler, react-router, TanStack Query, Zustand, react-hook-form, shadcn/Radix, Vitest with MSW, Playwright. No new library, no backend change.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`: 4.1, 4.2, 4.4, 4.6, R2, R3, R4, R6, R8, R9, section 5 row `place`. Server contract: `docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-server.md`. Layout and wording: `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query/.superpowers/search-redesign/src.html`.

## Global Constraints

- **Start gate.** PR 1178 (`feat/screening-title`) and slice `server` are both in `origin/dev`, and `dev` is merged into this branch. Check: `grep -c "is_unstarted" frontend/types/api/schema.d.ts` and `grep -c "ProtocolSearchSave" frontend/types/api/schema.d.ts` are both at least 1, and `ProtocolQueryRead` and `protocol_fields` are in the same file. Else stop.
- **Before Task 1**, copy this plan and the spec (`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`) from `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query` over the same paths here: the copy of the spec in `dev` can be older. The prototype is not copied: read `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query/.superpowers/search-redesign/src.html`.
- Work only in this worktree. `npm ci --prefer-offline` if `node_modules` is empty. Never a bare `git stash`. The local database is shared: never `make db-fresh` or `reset-db`, no migration. No call to the real PubMed or to a model. Never print `backend/.env`.
- One PR to `dev`. Every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and names no model.
- **Privacy.** No text of a query, term, concept or question in a URL, a log, a toast id, history state or browser storage. History state carries field keys only.
- Text on screen goes through `t(ns, key)`. New copy: `frontend/lib/copy/protocolSearch.ts`, namespace `protocolSearch`, registered in `lib/copy/index.ts`. A key lands with its first use; a key whose last use goes is deleted in the same task.
- React Compiler: no `try/finally` and no `throw` inside `try` in hooks or components. Services return `ErrorResult<T>`.
- A pure function or export lands in the task that uses it (knip is at zero in two modes). No file above 800 lines. Replaced code is deleted in the task that replaces it.
- Buttons: one filled primary per screen or footer; footer order Cancel (outline), then primary. Dialogs give the focus back with `lib/dialogOpener.ts`. Follow `frontend-ux`, `frontend-development` and `web-testing` skills.
- New tests go to new files, never into a file near 800 lines: `ProtocolPage.test.tsx` has 799, `PastePubmedPanel.test.tsx` and `VersionsDialog.test.tsx` 790, `SuggestTerms.test.tsx` 787, `TryAnother.test.tsx` 767. These take only what a task names for them, and a new file takes what would pass 800: `leaveGuard.test.tsx` 757, `useStrategyDraft.test.tsx` 723, `protocol-final.ui.e2e.ts` 710, `RegisterPanel.test.tsx` 696.
- `protocolRead()` of `test/helpers/protocolFixtures.ts` gets no `is_unstarted`: the key is absent unless a test gives it, so tests that spread `is_empty: true` over a read still see the start box.
- **Equal query texts.** `sameQuery` of `lib/protocol/searchState.ts` (Task 6) alone decides it, by the server's rule (`same_query`): `\r` and `\n` at both ends do not count, everything else does. Never `===` or `trim()` on two query texts.
- **Limits.** `StrategyRead.protocol_fields` may be missing or null, and `ProtocolQueryRead.written` null. Their names have no prefix: `search_date_from`, `search_date_to` and `language_restrictions` are the fields `protocol_metadata.<name>`. In a comparison undefined, null and blank are equal.
- Each test file that opens the Search view or mounts `ProtocolPage` declares `vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}))` itself, beside its mock of the Supabase client: `vi.mock` is hoisted per module, so no helper does it.
- A dialog is a portal, which the `hidden` attribute does not hide: every dialog of the Search view is `open={visible && …}`, and what would open it while hidden waits in the view.
- Before a label changes: `grep -rnE "<label>" frontend/e2e frontend/test frontend/components --include='*.ts*'`.
- **Out of scope:** accordion, single box, concept counts, peer review, narrow layout (`workspace`); records (`titles`); planned rows, Articles views, redirect of the other `tab=search` links (`sources`); colour (`colour`).

**Gates**, before every commit, from the worktree root:

```bash
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

Expected: exit 0 and no line with `FAIL`. Never `scripts/fitness/run_all.sh`. "Run red" and "run green" below mean `npm run test:run -- <the files of the task>`. Commit = `git add` of the files named, then the message given plus the trailer.

## Review Focus

1. **Leaving drops work it should send, or keeps silent about work it loses.** Two owners become one. Pinned by `leaveDecision` (table) and "Leave without saving over protocol edits still sends a waiting strategy" (Task 4).
2. **A save of the search part carries, clears or overwrites something else of the page.** Pinned by "sends only edits of searches, keeps the title edit and the note", "a clash leaves the page's ledger empty" and "a kept value set back to the first text is stored, never dropped" (Task 7).
3. **An overwrite nobody saw.** Pinned by "databases and text both changed since the read: Replace asks about the databases too", "hand-typed dates are asked about before anything is sent" and "a strategy that changed is sent again only when query and limits are the same" (Task 8).
4. **The start box disappears for good, or hides a strategy.** Pinned by "the box is still offered after a search was saved" (Task 1) and "Search and back leaves the start box" (Task 4). A draft started from the box over an unsaved databases edit must still arrive: "a draft that ends over a databases edit lands and keeps the edit" (Task 1).
5. **A hidden view acts, or keeps bad news to itself.** Pinned by "hidden, the Search view opens no dialog and asks for no suggestion" (Task 4), "a save that fails after going to the document is said there" and "a save refused after leaving for Sources is said there" (Task 7).

## How it behaves, and what we decide

- **Views.** `protocolTab`: absent or unknown = document, `board`, `search`. Document and board mount and unmount as today (their text is in the form). Search mounts on first visit and then stays, hidden by the `hidden` attribute.
- **Search view on an unstarted protocol** counts as started for header, notices, left count. It does not set `started`: back on the document the start box is there.
- **A field asked for while the start box shows** (`state.goToField`) opens the document by hand, like a later section does today. This is what "Write the strategy in the protocol" uses.
- **Working strategy** has one owner, `useStrategyDraft` in `ProtocolPage`. The document field and Sources read through `useStrategyRead`.
- **The draft hook does nothing on unmount if the view was never opened** in this visit: it neither sends, tells nor drops.
- **Dates and languages** of a concept strategy are edited in the plan panel only; the Limits section keeps publication type and humans. With text or no strategy the panel shows the protocol's own fields.
- **Same or different** compares the saved strategy's `query_text` with `ProtocolQueryRead.query_text` by `sameQuery`, in the state line and in the line under the document's field alike, never with the whole text of the field: a note around the query changes nothing. `origin: typed` is always "Different", with Compare only; it includes any text over 200,000 characters, whatever it holds. `origin: none` is "Not in the protocol yet".
- **Save to protocol is off with "Nothing to save."** only when ALL hold: the same query (`sameQuery`); no edit of a field of `searches`; with a concept strategy, the three stored limits equal `protocol_fields` (null equals blank); `saved.row_version` equals `ProtocolQueryRead.strategy_version`; `saved_at` is not null. Otherwise it is on: the query alone may be equal while a date is stale or no frozen row exists. A hand-typed date beside a strategy without dates keeps it on, and such a save changes nothing.
- **Blocking edits.** With concepts: unsaved edits of `search_strategy`, dates or languages. With a text strategy: of `search_strategy` only, because dates and languages go with the save.
- **Who asks.** About the text, the server: the first request has `placement: null` and `keep` = what the page already chose to keep in `searches`, and the dialog opens on its 409. About hand-typed dates and languages, the page, before the first request: the server answers 200 there and overwrites them. `protocol_fields` missing or null → it asks nothing.
- **Which base a repeat speaks for.** `STRATEGY_TEXT_TYPED` comes before the server looks for clashes and names the text only. So the repeat carries the base of the FIRST request, and another field a colleague changed comes back as `FIELD_CLASH`. Only `FIELD_CLASH`, which names every clash, gives its own base to the repeat.
- **A finished AI draft** newer than the page lands also over unsaved edits, when all of them are fields of `searches`: they stay unsaved edits, or clash when the stored value moved. With any other edit it waits, as today.
- **After a run** nothing moves. The line stays until the next run, edit or its own link.
- **AI questions after a save.** The server answers the draft state with the newer number (server plan, Task 7, which holds the test of both halves), so `useAskedQuestions` does not change. The questions go for the one read between the two answers.
- **A save that ends out of sight** (view hidden, or page gone) as anything but `saved` is told by a toast without query text, with **Open Search**. Nothing is told after a change of account.

### Copy (`protocolSearch`, exact)

| Key | Text |
|---|---|
| `databases` `dates` `languages` | Databases · Dates · Languages |
| `any` `notSet` `fromDate` `untilDate` `betweenDates` | any · not set · from {{from}} · until {{to}} · {{from}} to {{to}} |
| `edit` `editLabel` `panelTitle` `done` `more` | Edit · Edit where and when to search · Where and when to search · Done · More |
| `publishedFrom` `publishedTo` `datesReason` `languagesReason` | Published from · Published to · Reason for the dates · Reason for the languages |
| `panelStrategyHint` | Dates and languages are limits of the strategy. Databases and More are fields of the protocol. |
| `save` `saving` `notManager` | Save to protocol · Saving to the protocol · A manager saves this to the protocol. |
| `same` `different` `notYet` `unread` | Same as the protocol · Different from the protocol · Not in the protocol yet · Could not compare with the protocol |
| `questionChanged` | The research question changed after this strategy was saved. |
| `menuLabel` `compare` `useTheirs` | What to do about the difference · Compare · Use the protocol's strategy |
| `compareTitle` `inProtocol` `inSearch` | Compare with the protocol · In the protocol · In Search |
| `useTitle` `useBody` `useConfirm` | Use the protocol's strategy? · It replaces the strategy in Search. Known articles stay. · Use it |
| `offUnsaved` `offConflict` `offEmpty` | Wait until the strategy is saved. · Choose a version of the strategy first. · Add a term first. |
| `offSaving` `offClash` `offDraft` `offEdits` | Wait for the protocol to be saved. · Choose between the versions of the protocol first. · Wait for the AI draft to end. · Save or discard your edits first. |
| `offReading` `offSame` | Reading what the protocol has. · Nothing to save. |
| `onlyReviewers` | Only reviewers and managers can check PubMed. |
| `goToField` `openSearch` `write` | Go to field · Open Search · Write the strategy in the protocol |
| `sameWorking` `differentWorking` | Same as the working strategy · Different from the working strategy |
| `buildFromQuestion` | Build from your question |
| `saved` `goToSources` `searchSaved` | Saved to the protocol. · Go to Sources · Search saved |
| `notAmendment` `recordAmendment` | This change is not yet an amendment. · Record amendment |
| `strategyChanged` | {{name}} changed the strategy. Read it and save again. |
| `saveFailed` | Could not save to the protocol. Try again. |
| `leftNotSaved` `leftChoose` `leftRefused` | The strategy was not saved to the protocol. · The protocol holds something else. Choose in Search what to keep. · A field of the search was refused. Open Search to see it. |
| `typedTitle` `clashTitle` | The protocol already has a search strategy · The protocol has other values |
| `now` `new` `empty` `replace` `keepAndAdd` | Now · New · Empty · Replace · Keep the text and add the query |

`layout.navSearch` becomes `layout.navSources` = "Sources"; `protocol.sectionSearch` = "Search" is the sidebar child; the document heading stays `protocol.sectionSearches` = "Searches".

### Mixed versions

A new browser with the previous web: no `is_unstarted` → `is_empty` decides; `GET /search-strategy/protocol` is 404 → "Could not compare with the protocol", Try again, Save off with the same words; no `protocol_fields` → no question about hand-typed limits, and never "Nothing to save.". The page, the workspace, runs and the page's own Save work. An old browser with the new web is the server plan's subject.

## Requirement map

| "Must be proved" (spec section 5, `place`) | Test (task) |
|---|---|
| guard with both dirty | `leaveDecision` table; "with both unsaved it asks once, and leaving drops the failed strategy" (4) |
| view change keeps half-typed text | "a term half typed and a title edit are there after Search, document, board and back"; "coming back finds the limit as it was written, and leaving from the document asks about it" (4) |
| "Leave without saving" still sends a waiting strategy | "Leave without saving over protocol edits still sends a waiting strategy" (4) |
| a run with unsaved protocol edits loses none | "a run stays in the view and keeps a title edit" (4) |
| go to field from each view | `fieldTarget` table; "from the document, the board and Search"; "a missing strategy text, with Search never opened" with, without and failing (5) |
| box still offered after a save | "the box is still offered after a search was saved"; "with an unsaved databases edit, Research question still goes back to the box"; "a draft that ends over a databases edit lands and keeps the edit" (1); e2e (9) |
| header bar sweeps | `protocol-final` and `protocol-word` sweeps on the Search view (9) |
| third view, sidebar, G F, redirect, Sources, Run in place | Task 4 |
| plan panel | Task 5 |
| state line, menu, document line, question changed | Task 6 |
| Save to protocol, "Nothing to save.", after-save line, amendment, a save that ends out of sight | Task 7 |
| dialogs (typed text, hand-typed limits, clash), `STRATEGY_CHANGED` | Task 8 |
| 4.6, Search view: loading, empty, error, no right | "Search view, loading: …", "… empty: …", "… error: …", "… no right: …" (4) |
| 4.6, total and records, no right | "a viewer is told who can check PubMed, and nothing is asked" (4) |
| 4.6, state line: loading, empty, error, no right | "state line, loading: …", "… empty: …", "… error: …", "… no right: …" (6) |
| previous web | "with the previous API an empty protocol shows the box" (1); "the previous web (404) leaves the workspace usable" (6); "without protocol_fields nothing is asked" (8) |
| one E2E flow; docs | Task 9 |

---

### Task 1: One start rule

**Files:** Modify `frontend/lib/protocol/ledger.ts`, `hooks/protocol/useProtocolFacts.ts`, `hooks/protocol/useProtocolDocument.ts` (`adoptNewest` near :149, the two arrival effects near :399), `components/protocol/ProtocolBody.tsx` (`untouched`), `components/protocol/ProtocolNotices.tsx` (`QuestionsLine` :140, `DraftNotices` :179 and :215), `components/protocol/DraftOutcome.tsx` (`DoneLine` :18), `hooks/protocol/useProtocolDraft.ts` (`useFinishedDraft`). Test: create `components/protocol/__tests__/protocolUnstarted.test.tsx`; modify `lib/protocol/ledger.test.ts`, `components/protocol/__tests__/{ProtocolArrival,ProtocolNotices.draft,protocolSidebar}.test.tsx`. `test/helpers/protocolFixtures.ts` does not change (Global Constraints).

**Interfaces.** Produces, in `ledger.ts`:

```ts
/** Nothing outside the section Searches is stored. The previous API does not say: then an empty protocol. */
export const isUnstarted = (read: ProtocolRead): boolean => read.is_unstarted ?? read.is_empty;
/** An unsaved edit of a field outside the section Searches. */
export const editsOutsideSearches = (edits: Edits): boolean;
// useProtocolDraft.ts
/** The version the project's last draft wrote, once it is done; it only looks at the cache, as `useDocumentReadFailed`. */
export function useFinishedDraft(projectId: string): number | null;
```

`isStarting(edits, ledger)` = `isUnstarted(ledger.read) && !ledger.started && !editsOutsideSearches(edits)`.

**Rules.** The five readers of `is_empty` for the box change here together: `isStarting`, `untouched`, the "own question" flag (`undefined` when unstarted, else `{own: true}`), and both arrival effects. `useFinalActions` (`markable`), Word and Export keep `is_empty`. After this task `grep -rn "is_empty" frontend/{components,hooks,lib}` finds only `ledger.ts`, `useFinalActions.tsx` and tests.

**The way back to the box** (spec R9) looks at `editsOutsideSearches`, not at `isDirty`, everywhere: `untouched` in `ProtocolBody` and `onChangeIdea` in `QuestionsLine`. `isDirty` stays where the question is whether anything is unsaved: the header's Save, the leave guard, versions, export.

**A finished draft lands over edits of `searches`.** The box can now show over an unsaved databases edit. `adopt` refuses a newer read while anything is edited, so a draft started there would leave the box on its spinner for good. In `adoptNewest`, after the `busy` check and when `adopt` changed nothing: if `useFinishedDraft` gives a version greater than `ledger.read.version ?? 0`, the cached read has at least that version, there are edits and none is outside `searches`, and the ledger has no open clash and no refused save, then `settle(latest.current, edits(), newest, {})`. Set `latest.current` before `form.reset`, as the function does today, because the reset calls it again. The effect that calls `adoptNewest` also depends on the finished version: the read of the protocol can come before that of the draft. `DraftNotices` (`arriving`) and `DoneLine` use `editsOutsideSearches` too, so nobody reads that the draft waits for a save.

- [ ] **Step 1: Failing tests.**
  - `ledger.test.ts`, "isUnstarted": `{is_unstarted: true, is_empty: false}` → true; `{is_unstarted: false, is_empty: true}` → false; `is_unstarted` undefined or null → `is_empty`.
  - `ledger.test.ts`, "editsOutsideSearches": `{}` false; `{search_strategy: 'x'}` false; `{'protocol_metadata.databases': ['PubMed']}` false; `{title: 'x', search_strategy: 'x'}` true (use the title's real key).
  - `protocolUnstarted.test.tsx`: "the box is still offered after a search was saved" (read with `search_strategy`, `is_empty: false`, `is_unstarted: true` → start box heading present); "with the previous API an empty protocol shows the box" (no `is_unstarted`, `is_empty: true`); "a draft that ends over a databases edit lands and keeps the edit" (Fill it in myself, type databases, Research question → box, Draft my protocol, the draft ends → the document shows the drafted title, databases still holds the typed text and is unsaved, no clash notice, no spinner); "the same, with the protocol read before the draft state"; "a databases value stored meanwhile by somebody else is a clash"; "over a title edit the draft waits, as today"; "a draft that ends during a save lands when the save ends".
  - `ProtocolNotices.draft.test.tsx`: "a first draft over a protocol that holds only a search is not the person's own question" → the POST body has no `own: true`.
  - `ProtocolArrival.test.tsx`: "an arrival by hand opens a protocol that holds only a search" → document open, start text in the review question.
  - `protocolSidebar.test.tsx`: "Research question goes back to the box when only the search is written"; "with an unsaved databases edit, Research question still goes back to the box", and the edit is there after Fill it in myself.
  - `ProtocolNotices.draft.test.tsx`: "with an unsaved databases edit the questions still offer to change the idea".
- [ ] **Step 2: Run red.** Expected: `isUnstarted is not a function`, and the page tests find the document, or the spinner after the draft ended.
- [ ] **Step 3: Implement**, then **run green: the whole suite**, `npm run test:run`. Seven files build an empty protocol by spreading over a read, outside the files of this task.
- [ ] **Step 4: Gates. Commit** `feat(protocol): the start box looks past the search section`.

---

### Task 2: Every half-typed box of the workspace counts

**Files:** Modify under `frontend/components/search/strategy/`: `AddTerm.tsx`, `MeshPicker.tsx`, `ConceptBlock.tsx`, `ConceptList.tsx`, `KnownArticles.tsx`, `StrategyCheckPane.tsx`, `LimitDialog.tsx`, `LimitsSection.tsx`, `StrategyView.tsx`. Test: `test/components/StrategyNotSaved.test.tsx`.

**Interfaces.** Consumes `useUnfinished(unfinished: boolean, onUnfinished: OnUnfinished)`. Produces the prop `onUnfinished: OnUnfinished` on `AddTerm`, `MeshPicker`, `KnownArticles`, `StrategyCheckPane`, `LimitDialog`, `LimitsSection`.

**Rules.** A box counts while its text, trimmed, is not empty: the term, the MeSH search text, the known-article box. The limit form counts while it is open and any of from, to, chosen or reason has a value. Submitting, emptying or unmounting uncounts it. It stops neither the save nor a run. Still in `SearchTab`, whose guard already hears the count.

- [ ] **Step 1: Failing tests** in "work that is unfinished": `it.each` over `a term`, `a MeSH search`, `a known article`, `a limit`: "%s half typed asks before leaving, and nothing asks once it is emptied" (the limit is **Publication type**, because Task 5 moves dates and languages out of this dialog): type, press `Go to PRISMA` (`fireEvent.click` for the limit, whose dialog covers the page), expect the `alertdialog`; `Keep editing`; clear (for the limit, close its dialog); press again, no `alertdialog`, PRISMA shown. Plus "a half-typed term stops neither the save nor the run".
- [ ] **Step 2: Run red.** Expected: no `alertdialog` in the four cases.
- [ ] **Step 3: Implement. Run green** with `ConceptList`, `KnownArticles`, `LimitsSection`, `ReusedSources` tests.
- [ ] **Step 4: Gates. Commit** `feat(search): leaving asks about any half-typed box of the strategy`.

---

### Task 3: Registers read the strategy without owning it

**Files:** Create `frontend/hooks/search/useStrategyRead.ts`. Modify `hooks/search/useStrategyDraft.ts`, `components/search/RegisterPanel.tsx`, `components/search/SearchSection.tsx`, `components/search/SearchTab.tsx`. Test: create `test/useStrategyRead.test.tsx`; modify `test/useStrategyDraft.test.tsx`, `test/components/RegisterPanel.test.tsx`.

**Interfaces.** Produces:

```ts
// useStrategyRead.ts
export function strategyQueryOptions(queryClient: QueryClient, projectId: string); // key, queryFn with `newer`; moved here from useStrategyDraft
export function strategyView(session: StrategySession, server: StrategyRead | null):
  Pick<StrategyDraft, 'document' | 'saved' | 'unsaved' | 'state'>;                  // moved, pure; used by both hooks
export interface StrategyReading {
  page: StrategyPageRead | undefined; loadError: Error | null; reload(): void;
  document: StrategyDocument | null; saved: StrategyRead | null; unsaved: boolean;
}
export function useStrategyRead(projectId: string, enabled: boolean): StrategyReading;
```

**Rules.** `useStrategyRead` writes nothing, has no unmount effect, never sets `visible`. A draft still being sent by a view that is gone is in `stores/strategyDrafts`, so `unsaved` stays true until it is answered and the register waits. `useStrategyDraft(projectId, enabled, visible)`: on unmount, and only then, it returns at once when `enabled` was false in its last render. `RegisterPanel` and `registerErrorMessage` take a `StrategyReading`; `SearchSection` calls `useStrategyRead(projectId, searchPanel === 'register')` itself; `SearchTab` enables the draft with `visited` alone.

- [ ] **Step 1: Failing tests.** `useStrategyRead.test.tsx`: "gives what the server holds"; "gives the draft another view left, unsaved until its save is answered"; "an unmount sends nothing and drops nothing" (dirty session in the store, unmount, 0 PUT, session still there); "an older read never wins". `useStrategyDraft.test.tsx`: "never opened, it neither sends nor drops on unmount". `RegisterPanel.test.tsx`: existing tests stay as written.
- [ ] **Step 2: Run red.** Expected: module `useStrategyRead` not found; the draft test sees 1 PUT.
- [ ] **Step 3: Implement. Run green** with `RegisterPanel`, `SearchSection`, `StrategyView`, `useStrategyDraft`.
- [ ] **Step 4: Gates. Commit** `refactor(search): the register panel reads the strategy by itself`.

---

### Task 4: The Search view, the old link, Sources, and one guard

The move. Nothing of the workspace is redesigned.

**Files:**
- Create: `frontend/lib/protocol/leaveDecision.ts` + `.test.ts`; `lib/protocol/view.test.ts`; `components/navigation/OldLinks.tsx`; `components/protocol/search/ProtocolSearchView.tsx`; `components/protocol/__tests__/protocolSearchView.test.tsx`; `components/protocol/__tests__/protocolSearchStates.test.tsx`; `test/components/SourcesLeave.test.tsx`; `lib/copy/protocolSearch.ts`.
- Test, modify: `test/helpers/searchHarness.tsx`; the 13 files that need the mock of `useAuth` (Test harness, below); the files of Step 3.
- Modify: `lib/protocol/view.ts`; `App.tsx` (the `AppShell` layout route); `components/protocol/{ProtocolPage,ProtocolBody,ProtocolNotices,ProtocolHeaderActions,ProtocolViewTabs}.tsx`; `components/protocol/final/useFinalActions.tsx`; `hooks/protocol/{useProtocolFacts,useGoToField}.ts`; `hooks/search/{useStrategyDraft,usePanelGuard}.ts`; `components/search/SearchSection.tsx`; `components/search/strategy/{StrategyView,StrategyStart,StrategyCheckPane,LimitsSection,LimitDialog}.tsx`; `components/layout/{sidebarConfig,sectionViews}.ts`; `components/navigation/{Topbar,SectionViewSwitcher}.tsx`; `pages/ProjectView.tsx`; `lib/copy/{layout,navigation,protocol,index}.ts`.
- Delete: `components/search/SearchTab.tsx`; the `search` entry of `sectionViews`; `isBoard`; `navigation.viewsSearchAria`, `tabStrategy`, `tabSources`; `layout.navSearch`; the `search` case of `narrowStart()` in `Topbar` (`w-28`) with its part of the comment, and the `search` branch of `SectionViewSwitcher`; `StrategyStart.onLogSearch`; `alsoUnsaved`, `sentOnLeave`, `abandonAlso` of `usePanelGuard`; `unsavedStrategy`, `strategySentOnLeave`, `onAbandonStrategy`, `visible`, `draft`, `saved`, `toFocus`, `onStarted`, `onFocus` props of `SearchSection` (the last four become its own state).

**Interfaces.** Produces:

```ts
// view.ts
export type ProtocolView = 'document' | 'board' | 'search';
export const viewOf: (params: URLSearchParams) => ProtocolView;
export const searchViewLink: (projectId: string) => string; // /projects/<id>?tab=protocol&protocolTab=search
/** The new address of an old link to the strategy, or null. */
export const oldStrategyLink: (params: URLSearchParams) => URLSearchParams | null;
// leaveDecision.ts
export interface Unsaved { protocol: boolean; strategy: boolean; strategySentOnLeave: boolean; halfTyped: boolean }
/** `to`: inside the protocol page, elsewhere in the app, or out of it (sign-out, closing the tab). */
export function leaveDecision(unsaved: Unsaved, to: 'inside' | 'elsewhere' | 'out'): {asks: boolean; dropsStrategy: boolean};
// useProtocolFacts.ts
export function useStarting(doc: ProtocolDocumentApi): boolean; // isStarting && can_edit && viewOf(params) !== 'search'
// ProtocolSearchView.tsx
interface ProtocolSearchViewProps { doc: ProtocolDocumentApi; draft: StrategyDraft; visible: boolean; onUnfinished: OnUnfinished }
```

`StrategyView` loses `onLogSearch` and `onStarted`; it gains `onWrite?: () => void` and `fromQuestion: boolean`.

**Rules.**
- `oldStrategyLink`: only for `tab=search` with `searchTab=strategy`. Sets `tab=protocol`, `protocolTab=search`; deletes `searchTab`, `searchPanel`, `section`; keeps the rest. Every other `tab=search` is Sources, and a leftover `searchTab` is ignored.
- `OldLinks` is a layout route around `AppShell`, so shell, contexts and page see only the new address: `<Navigate replace state={location.state} …>` when the path is `/projects/:projectId` and the function answers, else `<Outlet/>`.
- `leaveDecision`: `inside` never asks. `elsewhere` asks for `protocol`, `halfTyped`, or `strategy && !strategySentOnLeave`. `out` asks for any of the four. `dropsStrategy` = not inside, `strategy && !strategySentOnLeave`. A half-typed box never makes a waiting strategy be dropped.
- `ProtocolPage` (`LoadedProtocol`): `visited` (set while rendering), `useStrategyDraft(projectId, visited, view === 'search')`, the `unfinished` count, a flush when the view stops being shown, and the page's only `useLeaveGuard`. `strategy` is `visited && draft.unsaved`. On "Leave without saving" call `draft.abandon()` only when `dropsStrategy`.
- `ProtocolBody` renders the box, document or board only when the view is not `search`. `useStarting` replaces every `isStarting && can_edit` in `ProtocolPage`, `ProtocolBody`, `ProtocolNotices`, `ProtocolHeaderActions`, `useFinalActions`.
- `opensField = showStart && isFieldKey(state.goToField)`: `doc.start('')`, and no focus on the review question, as for a later section.
- `ProtocolSearchView` is `div hidden={!visible}` with `min-h-0 flex-1 overflow-y-auto [container-type:size]`. The results pane's `max-h-[calc(100dvh-4rem)]` becomes `max-h-[calc(100cqh-1rem)]`, and it sticks to this pane.
- Hidden: no suggestions poll, no dialog, no header action, no panel toggle, no shortcut (as `StrategyView` does today by `visible`). Two dialogs have no such check today: `StartOverDialog` gets `open={visible && startingOver}`, and `StrategyView` gives `LimitsSection` the prop `visible`, whose `LimitDialog` gets `open={visible && dialog.open}`.
- What is written in the limit dialog must outlive that. Today `LimitForm` holds it and goes with the dialog's content, so Back would drop it in silence and uncount it. `LimitsSection`, which stays mounted, takes over the values of the form (from, to, chosen, reason) and its `useUnfinished` from Task 2, which counts while `dialog.open`, shown or hidden. Picking a kind in the menu starts them empty; Cancel, Escape, X and Add close and empty them. The problem shown may go with the content.
- A viewer (`!can_review`) reads "Only reviewers and managers can check PubMed." (`onlyReviewers`) in the results pane, under its title, where the total would be. Nothing is asked of PubMed for them.
- Start screen: **Build from your question** when `readValue(document, 'protocol_metadata.review_question')` has text, else **Build a search**; **Paste a PubMed query**; link-styled button **Write the strategy in the protocol**, managers only, which goes to the document's `search_strategy`. "Log a search I already ran" stays in Sources.
- Run: `StrategyCheckPane.onStarted` sets a line under the run button, `role="status"`: "Search saved" (or `search.savedNotStarted` when the import did not start) and **Go to Sources** → `guardedNavigate('/projects/<id>?tab=search')`. Nothing navigates by itself.
- Sidebar: Review's item keeps `id: 'search'`, `tab=search`, its icon and place, is labelled Sources, has no shortcut (`SidebarNavItem.shortcut` optional). The child `protocol-searches` is labelled Search, path `?tab=protocol&protocolTab=search`, no `goToSection` state, shortcut `F`. Active: `viewOf === 'search'` → it; `board` → question; else as today.
- `useStrategyDraft`'s "Open strategy" toast goes to `searchViewLink(projectId)`. `SearchSection.onBuild` becomes `guardedNavigate(searchViewLink(projectId))`.

**Test harness.** `test/helpers/searchHarness.tsx`: `STRATEGY_PATH = '/projects/p1?tab=protocol&protocolTab=search'`; `Shell` is wrapped in `OldLinks`, mounts `ProtocolPage` for `tab=protocol` and `SearchSection` for `tab=search`, and registers `createProtocolServer().handlers`. The mock of `useAuth` is declared by each test file that opens the Search view (Global Constraints): of the 16 that use the harness, all but `LogSearchPanel`, `ChangeSearch` and `PastePubmedPanel`, which stay in Sources. The buttons keep their names and go through `useGuardedNavigate`, as the sidebar does: "Strategy view" to the Search view, "Sources view" to `LIST_PATH`, "Go to another project" to the Search view of `p2`, whose protocol the harness serves too. Search and Sources are now two pages: going from one to the other unmounts the first. What outlives it is `stores/strategyDrafts` and the store of running imports.

- [ ] **Step 1: Failing pure tests.**
  - `view.test.ts`: "viewOf" for none, `board`, `search`, `x`; "oldStrategyLink" table: `tab=search&searchTab=strategy&searchPanel=log&x=1` → `tab=protocol&protocolTab=search&x=1`; `tab=search`, `tab=search&searchTab=sources&searchPanel=paste`, `tab=protocol&searchTab=strategy` → null.
  - `leaveDecision.test.ts`: `it.each` over all 16 states × 3 exits; expected values written out for these rows: nothing/elsewhere → `{false,false}`; protocol + waiting strategy/elsewhere → `{true,false}`; protocol + failed strategy/elsewhere → `{true,true}`; waiting strategy alone/elsewhere → `{false,false}`, /out → `{true,false}`; half-typed + waiting/elsewhere → `{true,false}`; everything/inside → `{false,false}`. The rest are checked against the two sentences of the rule.
- [ ] **Step 2: Failing page tests.** In `protocolSearchView.test.tsx`:
  - "the old link opens the Search view, replacing itself" (Back leaves the project).
  - "an empty protocol opens Search, not the start box, and the header behaves as on a started one".
  - "Search and back leaves the start box".
  - "Write the strategy in the protocol opens the document at the field, from an empty protocol too" (focus on `fieldId('search_strategy')`).
  - "a term half typed and a title edit are there after Search, document, board and back"; no `alertdialog`.
  - "with both unsaved it asks once, and leaving drops the failed strategy"; "Leave without saving over protocol edits still sends a waiting strategy" (1 PUT, title not saved).
  - "going to the document sends a waiting strategy at once".
  - "hidden, the Search view opens no dialog and asks for no suggestion": a conflict that comes while on the document; and `it.each` over the limit dialog (**Publication type**, a type chosen and half a reason) and the Start over dialog: document, Search, open it, browser Back → the document shows and neither `dialog` nor `alertdialog` is in the page.
  - "coming back finds the limit as it was written, and leaving from the document asks about it" (Forward → the dialog with the type and the reason; Back, then Go to another project → the question).
  - "coming back finds Start over still asking, and nothing was started over" (0 PUT, the concepts there; Cancel gives the focus back to Start over).
  - "a run stays in the view and keeps a title edit; Go to Sources asks about the edit".
  - "with a review question the start screen offers Build from your question, without one Build a search" (`it.each`; an unsaved question counts).
  - "a reviewer has no Write the strategy in the protocol, a manager has".
  - "the results pane is measured from the view" (class `max-h-[calc(100cqh-1rem)]`, no `100dvh`).

  In `protocolSearchStates.test.tsx`, one test per state of spec 4.6:
  - "Search view, loading: the skeleton".
  - "Search view, empty: the start screen".
  - "Search view, error: could not load, and Try again reads it".
  - "Search view, no right: a viewer reads the whole strategy and gets no write control".
  - "a viewer is told who can check PubMed, and nothing is asked" (the exact sentence; 0 calls to check, counts and suggestions; a reviewer does not read it).
- [ ] **Step 3: Existing tests that change.** Navigation:
  - `sidebarConfig.test.ts`: "opens the Review group with Search, on `G F`" → "opens the Review group with Sources, without a shortcut"; the G-prefix list; third child `['Search', '/projects/p1?tab=protocol&protocolTab=search', 'F']`; the active table gains `?tab=protocol&protocolTab=search` → `protocol-searches`. `ProjectSidebar.test.tsx`, `MobileSidebar.test.tsx`: the mocked key.
  - `test/projectSectionNav.test.tsx` "G then F reaches Search, and G then S still opens the switcher": after `gf`, section `protocol`, `tab=protocol`, `protocolTab=search`; the same after `gs`. (`useNavigationShortcuts.test.tsx` has no G F test and does not change.)
  - `Topbar.headerActions.test.tsx`: drop `search` from the slot test, with its `w-28`. `leaveGuard.test.tsx` "another view of the same page never asks": add the Search view.

  Tests that relied on Sources and the strategy mounted together, or on a run moving the person. "Store" = `act(() => patchStrategyDraft('p1', {local: {document, base}}))` while the panel stands, which is what a draft left by the Search view looks like there. "Order" = write in Search first, then **Sources view**, then open the panel. The order cases of `RegisterPanel` go to a new `test/components/RegisterPanelOrder.test.tsx` if the file would pass 800 lines.

  | File, test | Fate |
  |---|---|
  | `RegisterPanel` "a Run refused as too large is over once the strategy is edited" | rewritten, store: a draft over a base of version 2, nothing unsaved → no alert, Check on |
  | `RegisterPanel` "with unsaved changes both buttons are closed" | rewritten, store after `checkBoth`: an unsaved draft → "Save your changes first.", both off; plus order: the save held back, panel opened, off; released, Check on |
  | `RegisterPanel` "with a conflict of the strategy both buttons are closed" | rewritten, store after `checkBoth`: a `conflict` in the session → the sentence, both off; plus order: an edit over a server that has version 2, Sources at once, the save conflicts there, panel opened → the sentence, Check off |
  | `RegisterPanel` "a refused word is not named once the strategy has another version" | rewritten, store: a base of version 2 without the word → no alert, Check on |
  | `RegisterPanel` "a refused Run says nothing of a strategy being edited" | rewritten, store: an unsaved draft → the sentence and no alert; then a saved base → sentence gone, still no alert |
  | `RegisterPanel` "a word with * is listed as not sent…" (:154), "a strategy not yet built leads to Build a search" (:463) | address: `protocolTab=search` |
  | `RunOutlivesPanel` "moves nobody: on ClinicalTrials.gov", "moves nobody: a pasted PubMed query" | rewritten by leaving and coming back, in a `describe` "a run that ends while Search is on screen": the address stays `protocolTab=search`, no toast; back in Sources the new row is in the list and no panel is open. The focus on the row is deleted: its state goes with Sources |
  | `StrategyNotSaved` "%s is said there, until the strategy is shown", "says nothing while the strategy is on screen" | stay, by leaving and coming back through the buttons |
  | `StrategyNotSaved` "is said too when a run moved the person to Sources" | deleted: a run moves nobody |
  | `StrategyView` "nothing yet: Log a search I already ran goes to Sources with the log panel open" | deleted: the button is gone |
  | `StrategyView` "with a saved strategy and no search, Build a search on Sources shows it…", "Build a search on Sources before the read answered starts nothing", "a failed read offers a retry, and Sources still works" | stay, through the guarded navigation |
  | `StrategyView` "switching views keeps a pasted query and an unsaved strategy, and sends the draft at once" | rewritten as "going to Sources sends the draft at once, and coming back finds it". The pasted query kept is deleted: leaving Sources with it now asks (next row) |
  | `StrategyView` "a question about a panel still sends a valid strategy draft" | deleted here, rewritten in the new `test/components/SourcesLeave.test.tsx` as "Sources asks about a pasted query, and Leave without saving still lets a strategy left by Search be saved" (order, save held back, paste, Go to PRISMA → 1 PUT kept, no session dropped) |
  | `SuggestTerms` "leaving for Sources and coming back finds the run" | stays: it reads the run again |
  | `SearchSection` "a run, an edit and a save: Sources says its query differs", "after Use the other version with another query, Sources says so too" | rewritten: after the run the person presses **Sources view**, then as before |
  | `SearchSection` "an empty project offers Build a search, and ?tab=search opens Sources" | stays |
  | `RunEndedToast`, the `strategy` kind and "of the Strategy view is never put in the paste box" | stay: they leave for PRISMA |
  | `StrategyCheckPane` "Run sends the version, then the new row in Sources has the focus" | rewritten: "Run sends the version, stays in the view and says Search saved"; the focus on the row is deleted |
  | `StrategyCheckPane` "a run whose import did not start says in Sources that the search is saved" | rewritten: says it in the pane |
  | `StrategyCheckPane` "two presses make one run", "a lost answer says the search may have been saved", "an edit during a run keeps its outcome: import %s", "a run stays busy, and Start over closed…" | the `searchTab=` asserts become "still `protocolTab=search`" and, after a run, the line in the pane; the edit is sent by its autosave |
  | `StrategyCheckPane` "in two columns the pane is never taller than the window, and scrolls by itself" | "than the view" |

  After this step `grep -rn "searchTab" frontend --include='*.ts*'` finds only `lib/protocol/view.ts` and its test, `OldLinks` tests and e2e.
- [ ] **Step 4: Run red.** Expected: `viewOf`, `leaveDecision` not found; the page tests find the document.
- [ ] **Step 5: Implement. Run green:** `npm run test:run` (whole suite: the harness serves 16 files).
- [ ] **Step 6: Gates. Commit** `feat(protocol): the search strategy is a view of the protocol, and Review keeps Sources`.

---

### Task 5: Where and when to search, and Go to field

**Files:**
- Create: `frontend/components/protocol/search/PlanLine.tsx`, `PlanPanel.tsx`, `StrategyLimits.tsx`; `lib/protocol/fieldTarget.ts` + `.test.ts`; `components/protocol/__tests__/planPanel.test.tsx`.
- Modify: `components/protocol/search/ProtocolSearchView.tsx`; `components/protocol/ProtocolField.tsx` (`idPrefix`); `lib/protocol/fields.ts` (`fieldId`); `hooks/protocol/useGoToField.ts` and its callers `ProtocolHeaderActions`, `StartingTextMenu`, `ProtocolBody`, `ProtocolNotices` (two), `DraftOutcome`; `components/search/strategy/{LimitsSection,LimitDialog}.tsx`. Test also: `test/hooks/useGoToField.test.tsx`, `ProtocolDocument.test.tsx`, `ProtocolDocument.reviewType.test.tsx`, `protocolBoardPage.test.tsx`, `protocolMissingTotal.test.tsx`, `ProtocolFinal.test.tsx`, `test/components/LimitsSection.test.tsx`.

**Interfaces.** Produces:

```ts
export const fieldId = (key: ProtocolFieldKey, prefix = ''): string; // `${prefix}protocol-…`
export const PLAN_PREFIX = 'search-';
export type FieldTarget = 'here' | 'document' | 'search' | 'panel';
export function fieldTarget(key: ProtocolFieldKey, at: {view: ProtocolView; typedOrRefused: boolean; hasStrategy: boolean}): FieldTarget;
export function useGoToField(doc: ProtocolDocumentApi): (key: ProtocolFieldKey, select?: Selection) => void;
```

**Rules.**
- `fieldTarget`, in this order: a criteria key (`columnOf`) on the board → `here`; a key outside `searches`, or `typedOrRefused` → `document`; `search_strategy` → `search` with a strategy, else `document`; any other key of `searches` → `panel`. `document` when already there scrolls and focuses as today, with `REVEAL_FIELD`. No `getElementById` takes part in the decision.
- `typedOrRefused`: the key is in `editsIn(form.getValues(), ledger)` or `form.getFieldState(key).error`.
- `hasStrategy` is asked for only when the answer depends on it: `search_strategy`, neither typed nor refused. Not read yet is not the same as none, and on the board nobody may have read it. So `useGoToField` waits for `queryClient.ensureQueryData(strategyQueryOptions(queryClient, projectId))` (Task 3; a cached page answers at once), then looks at `strategyView(strategySessionOf(projectId), page.strategy).document`, which also knows a first strategy not saved yet. A read that fails opens the document. An answer that comes after another request or after the address changed moves nobody. All other keys are decided at once.
- Going to `search` or `panel` pushes `searchViewLink` with `state: {goToField: key}`. `ProtocolBody` takes the state for the document; `ProtocolSearchView` takes it, once and with replace, when the view is `search`: panel open, focus on `fieldId(key, PLAN_PREFIX)`, More open when the field is there; for `search_strategy` the focus goes to the view's own container (`tabIndex={-1}`). For dates and languages with a concept strategy the limit's own input takes it.
- **PlanLine**, first in the view, on the start screen too: Databases, Dates, Languages, each with its value or `any` (databases: `not set`), then **Edit** for managers and, with a concept strategy, for reviewers. A viewer has no Edit. Who cannot edit the protocol reads the protocol's stored databases, never the form.
- **PlanPanel**: `DialogContent size="md"`. Databases; then dates and languages; then a closed **More** with `other_id_methods`, `unpublished_studies`, `published_search_url`. Form fields are `ProtocolField` with `idPrefix={PLAN_PREFIX}`: labels, AI marks and errors come with them. With text or no strategy the dates and languages are `ProtocolField` too.
- **StrategyLimits** (concept strategy): from, to, languages, a reason for each, taken over from `LimitDialog` with its bounds and messages. A valid limit goes to `draft.edit` at once; emptying all its values removes it. An incomplete one is not sent, says its problem on **Done**, which then stays open, and counts in `onUnfinished`. Escape or X drops only the incomplete one. Locked during a conflict.
- `LimitsSection` offers publication type and humans only; the date and language branches of `LimitDialog` are deleted, with from and to in the values `LimitsSection` holds. It keeps `visible` and `open={visible && dialog.open}` (Task 4).
- **Done** closes and saves nothing in the protocol: databases and More wait for a Save. The focus returns to Edit.
- The panel is `open={visible && panelOpen}`. Browser Back with it open shows the other view without it; the text of an incomplete limit and `useUnfinished` live in `ProtocolSearchView`, not in the dialog, so coming back finds the panel as it was.

- [ ] **Step 1: Failing tests.**
  - `fieldTarget.test.ts`: `it.each` with view × key: title, a criteria key, `search_strategy`, databases, `search_date_from`, `published_search_url` × document, board, search × clean/typed × strategy/none, expected values per the rule.
  - `planPanel.test.tsx`: "the line says databases, dates and languages, and any when nothing limits"; "with concepts a date and its reason go to the strategy, and nothing to the form"; "a date without a reason keeps the panel open on Done and is not sent"; "emptying the dates removes the limit"; "with a text strategy the dates are the protocol's fields"; "databases typed here are an unsaved edit of the page, there in the document"; "no id is twice in the page"; "a reviewer edits limits and reads databases; a viewer has no Edit"; "closing returns the focus to Edit"; "Back with the panel open leaves no dialog over the document, and half a date is there on return"; "databases typed in the panel outlive a draft started from the start box" (panel, document, box, draft ends → drafted fields shown, databases unsaved).
  - `protocolBoardPage.test.tsx`: "from the document, the board and Search": `it.each` over the three views, missing total for databases → panel open, focus in it; for a title → document, focus in it; "a databases text the server refused opens the document". And "a missing strategy text, with Search never opened" from the board: with a strategy on the server → `protocolTab=search`, focus in the view; without → the document, focus in the field; with a failing read → the document; "an answer after the person moved on moves nobody".
  - `LimitsSection.test.tsx`: the date and language rows move to `planPanel.test.tsx`; the menu test expects Publication type and Humans only; "half a date in the open dialog…" uses the panel.
  - `ProtocolFinal.test.tsx` "Go to field closes the dialog and the field has the focus": its field is `search_strategy`, which now waits for the strategy read. Serve a strategy read that answers null, and expect the focus in a `waitFor`.
- [ ] **Step 2: Run red.** Expected: `fieldTarget` not found; no button "Edit where and when to search".
- [ ] **Step 3: Implement. Run green** with every file named above, `ProtocolPage.test.tsx` and `ProtocolNotices.draft.test.tsx`, which also check the focus after a jump.
- [ ] **Step 4: Gates. Commit** `feat(protocol): where and when to search is one panel, and Go to field finds it`.

---

### Task 6: The state line, its menu, and the document's line

**Files:** Create `frontend/hooks/protocol/useProtocolQuery.ts`, `lib/protocol/searchState.ts` + `.test.ts`, `components/protocol/search/ProtocolState.tsx`, `CompareDialog.tsx`, `UseProtocolStrategyDialog.tsx`, `StrategyFieldLine.tsx`, `components/protocol/__tests__/protocolState.test.tsx`. Modify `services/strategyService.ts`, `lib/query-keys/protocol.ts`, `hooks/search/useStrategyDraft.ts` (`replace`), `StrategyCheckPane.tsx` (slot), `StrategyView.tsx`, `ProtocolSearchView.tsx`, `ProtocolField.tsx`, `test/helpers/protocolFixtures.ts` (handler for the new GET, default `origin: 'none'`).

**Interfaces.** Produces:

```ts
// strategyService.ts
export type ProtocolQueryRead = components['schemas']['ProtocolQueryRead'];
export function fetchProtocolQuery(projectId: string): Promise<ErrorResult<ProtocolQueryRead>>; // GET /search-strategy/protocol
// protocolKeys
searchQueries: (projectId: string) => [...] // the prefix of every searchQuery of the project
searchQuery: (projectId: string, baseVersion: number, strategyVersion: number | null) => [...] // searchQueries + both
// useProtocolQuery.ts
export function useProtocolQuery(doc: ProtocolDocumentApi, strategyVersion: number | null, enabled: boolean): UseQueryResult<ProtocolQueryRead, Error>;
// searchState.ts
/** The server's `same_query`: the line breaks around a query are no part of it; other whitespace is. */
export function sameQuery(a: string, b: string): boolean; // core(a) === core(b), core = s.replace(/^[\r\n]+|[\r\n]+$/g, '')
export type SearchState = 'none' | 'typed' | 'same' | 'different';
export function searchState(read: ProtocolQueryRead, workingQuery: string): SearchState;
// StrategyDraft
/** The document replaced from outside its editors, which start again. Saved like any edit. */
replace(next: StrategyDocument): boolean;
// StrategyView and StrategyCheckPane
protocolSlot?: ReactNode; // drawn under the total, above the run
```

**Rules.**
- The key carries the protocol's `base_version` and the strategy's `row_version`, so a save that changes the protocol, a restore, the end of an AI draft and the adoption of a newer read all read it again. A save that only freezes the strategy changes neither: Task 7 invalidates `searchQueries` after every save. No previous data is shown for a new key: "none until read". `queryFn` throws `result.error`; no retry on 404.
- `ProtocolState` has one `role="status"` container, always mounted and empty until read, that holds the words only; menu, links and **Try again** stand beside it. So each change ("Different" → "Same" after a save) is spoken once.
- It is drawn in `protocolSlot` of the pane. With no strategy there is no pane: `StrategyView` then draws it under the start screen (and under "No strategy yet" for a viewer) when `origin` is not `none`, so that a project with typed text sees "Different from the protocol" and Compare.
- `searchState` compares with `sameQuery`. Line: `none` → "Not in the protocol yet"; `same`; `typed` and `different` → "Different from the protocol"; error → "Could not compare with the protocol" and **Try again**. `question_changed` adds its sentence under it. Same text for every role. No words when the working strategy is empty and `origin` is `none`.
- Menu (icon button, `menuLabel`) on "Different": **Compare** for all; **Use the protocol's strategy** for reviewers and managers, `origin: saved` with a `document`, off during a conflict.
- Compare: `DialogContent size="md"`, two labelled texts, stacked, "In the protocol" (`query_text ?? protocol_text`) and "In Search".
- Both dialogs are `open={visible && …}`.
- Use the protocol's strategy: `AlertDialog`; `current` = the working document; with none, the frozen document goes in as it is; on confirm `draft.replace({...read.document, known_articles: current.known_articles, …(current.peer_review ? {peer_review: current.peer_review} : {})})`, with `version` 2 when the result has a `peer_review` and 1 when not: the server refuses any other pair. The normal autosave sends it. Undo is not offered: the strategy before is in Compare until then.
- `StrategyFieldLine` under `search_strategy` in the document only (not with `idPrefix`): "Same as the working strategy" or "Different from the working strategy" when both are read, a strategy exists and `origin` is not `none`. It is `searchState(read, saved.query_text)`, the rule of the state line: `ProtocolQueryRead.query_text` against the saved strategy's query, `typed` is "Different". It never compares the text of the field, so a note around the query still reads "Same", and an unsaved edit of the field changes nothing until it is saved. **Open Search** always: it navigates to `searchViewLink` with `state: {goToField: 'search_strategy'}`, because the pressed button goes with the document and the focus must land in the view. Reads through `useStrategyRead` and `useProtocolQuery`; an error shows only Open Search.

- [ ] **Step 1: Failing tests.**
  - `searchState.test.ts`: origin × equal/other text, 6 rows; `saved` with the query between outer line breaks (`\r\n`, `\n`) → `same`, with an outer space → `different`.
  - `protocolState.test.tsx`, one test per state of spec 4.6: "state line, loading: no words until read"; "state line, empty: Not in the protocol yet"; "state line, error: could not compare, and Try again reads"; "state line, no right: a viewer reads the same text". Then: "same, different and typed each say theirs"; "the status container is there before the words and stays the same element"; "typed text without a strategy: the start screen says Different and offers Compare"; "neither dialog stands over the document after Back"; "the previous web (404) leaves the workspace usable"; "after a restore it is read again" (new `base_version` → 2 GETs); "the question changed is one line"; "Compare shows both texts and returns the focus"; "Use the protocol's strategy asks, then saves its document and keeps the known articles" (1 PUT with the frozen concepts and the current `known_articles`); "and keeps the current peer review" (the working document's `peer_review` is in the PUT, not the frozen one's, with `version: 2`); "a typed text offers Compare only"; "a viewer compares and cannot use it".
  - New `components/protocol/__tests__/strategyFieldLine.test.tsx`: "the strategy field says whether it is the working strategy"; "with a note before and after the query it is the same" (`search_strategy` = note + query + note, the read answers `saved` with the query); "typed text is different"; "Open Search goes there with an edit unsaved, and the view has the focus"; "without a strategy it only offers Open Search".
  - `useStrategyDraft.test.tsx`: "replace saves like an edit and restarts the editors" (`revision` grows by 1; false during a conflict).
- [ ] **Step 2: Run red.** Expected: modules not found.
- [ ] **Step 3: Implement. Run green** with `StrategyCheckPane`, `ProtocolDocument`, `ProtocolPage`.
- [ ] **Step 4: Gates. Commit** `feat(protocol): Search says whether the protocol has the same strategy`.

---

### Task 7: Save to protocol

**Files:** Create `frontend/hooks/protocol/useSaveSearch.ts`, `lib/protocol/searchSave.ts` + `.test.ts`, `components/protocol/search/SaveToProtocol.tsx`, `components/protocol/__tests__/saveToProtocol.test.tsx`. Modify `services/protocolService.ts`, `hooks/protocol/useProtocolDocument.ts`, `components/protocol/{ProtocolPage,ProtocolHeaderActions}.tsx`, `components/protocol/final/useFinalActions.tsx`, `ProtocolSearchView.tsx`, `lib/protocol/ledger.ts` (only if the shared step needs a type), `StrategyCheckPane.tsx` (Run becomes `variant="outline"` when `protocolSlot` has a save), `test/helpers/protocolFixtures.ts` (a POST handler that records bodies and answers as the server does: `STRATEGY_CHANGED`, then `STRATEGY_TEXT_TYPED` with the current base and the text only, then `FIELD_CLASH` with every value that moved since `base_version` and is not in `keep`, else 200, also over hand-typed dates; it skips a sent value equal to its base; it finds a known query in the stored text as whole lines, compared by `sameQuery`; a text over 200,000 characters is typed, and an `append` to it, or one whose result passes that, is refused again; after a 200 the GET of the protocol's query answers `saved` with `saved_at` and the strategy's version, also when no field changed and `base_version` stayed; it can be told to fail or wait). Create `components/protocol/__tests__/saveSearchOutOfSight.test.tsx`. Test also `ProtocolAmendment.test.tsx`.

**Interfaces.** Produces:

```ts
// protocolService.ts
export type ProtocolSearchSave = components['schemas']['ProtocolSearchSave'];
export function saveSearchToProtocol(projectId: string, body: ProtocolSearchSave): Promise<ErrorResult<ProtocolRead>>;
/** What a refused search save says, by its code; null when it is none of the three. */
export function searchRefusalOf(error: Error):
  | {code: 'STRATEGY_CHANGED'} | {code: 'STRATEGY_TEXT_TYPED' | 'FIELD_CLASH'; base: number; clashes: ProtocolClash[]} | null;
// searchSave.ts
export type SaveOff = 'unread' | 'reading' | 'unsaved' | 'conflict' | 'empty' | 'saving' | 'clash' | 'draft' | 'edits' | 'same';
export function whySaveIsOff(facts: SaveFacts): SaveOff | null;
export function searchEdits(edits: Edits): Edits; // keys of `searches`, never `search_strategy`
// ProtocolDocumentApi
/** `base`: the protocol read this save speaks for. `keep`: stored values the person saw and replaces. */
saveSearch(ask: {strategyVersion: number; placement: 'replace' | 'append' | null; base: number; keep: ProtocolClash[]}): Promise<SearchSaveOutcome>;
/** `base` of an outcome is what a repeat must speak for: of `typed`, the base this request carried; of `clash`, the refusal's. */
export type SearchSaveOutcome =
  | {kind: 'saved'} | {kind: 'typed' | 'clash'; base: number; clashes: ProtocolClash[]}
  | {kind: 'strategyChanged' | 'invalid' | 'failed' | 'busy'};
// useSaveSearch.ts; `query` is the read of useProtocolQuery (Task 6). Task 8 adds the questions.
export interface SaveSearch { save(): void; outcome: 'saved' | 'failed' | null }
export function useSaveSearch(doc: ProtocolDocumentApi, draft: StrategyDraft, query: ProtocolQueryRead | undefined, visible: boolean): SaveSearch;
```

**Rules.**
- `searchRefusalOf` reads the code first (`conflictOf`), and `details` only for the other two codes: `STRATEGY_CHANGED` has none. Not `clashesOf`, which knows `FIELD_CLASH` alone. `saveSearchToProtocol` gives `toResult` the third argument `(error) => conflictOf(error) !== null`, as `markProtocol` does: else a refusal, which holds protocol text, is logged.
- `saveSearch` runs inside `exclusive`, which toasts its `failure` text when the operation rejects. So the operation catches its own rejection and answers `failed`, and nothing is toasted there; only `AccountChanged` is passed on, which `exclusive` swallows without a toast. It validates with `form.trigger(<keys of searches>)`; sends `searchEdits(edits())`, `note: null`, `keep` = the page's kept entries of `searches` plus `ask.keep` (the later wins for one key), `base_version` = `ask.base`. The first request of a save has the ledger's base, taken at the press, and an empty `keep`. It never calls `setNote`, `commit(refuse(…))`, `keep` or a toast for success.
- **The step before sending is shared with `transmit`.** The server skips a sent value equal to its base, so a kept field set back to the text first read would be dropped in silence. Take the lines of `transmit` that call `needsNewBase` and `fetchFresh` into one function that answers the newer read, "not needed" or "could not be read"; each caller goes on by itself. `transmit` rebases, commits and asks on the page as today. `saveSearch` runs it when `ask.base` is the ledger's base, and touches neither form nor ledger: it rebases `searchEdits(edits())` alone, sends what survives from the newer base with an empty `keep`, or, when there are clashes, answers `clash` with the newer base. As the server then takes the newer base for seen, `search_strategy` and, with concepts, each limit whose stored value moved between the two reads is a clash of that answer too. None of it reaches the page's ledger, notice or Keep mine.
- On 200: `land(read, sent, computed)`, which keeps every other edit and invalidates as a save does. `computed` = the values the server worked out, read from the returned document: `search_strategy`, and with concepts each limit whose returned value is the one in `protocol_fields` (names and blanks as in Global Constraints). `land` still asks `edits(sent)`, then settles with `{...sent, ...computed}`. Do not give `computed` to `edits`: it would take the old text of an untouched field for an undo. So text typed in one of those fields while the save ran stays a plain unsaved edit, not a clash against the person's own save. After `land`, always, also when it took nothing: invalidate `protocolKeys.searchQueries(projectId)`. A save that only freezes the strategy leaves `base_version` and the strategy's version as they were, so nothing else would read `saved_at` again.
- On `typed` or `clash` it calls `fetchFresh()`, so that a clean page adopts the newer read, and gives the refusal back. The ledger's `clashes`, `kept`, `refused` stay as they were.
- 422 with at least one error that names a known field: `form.setError` as `transmit` does, outcome `invalid`, and, only while the view is visible, the page goes to the first one. Any other error: `failed`, a 422 that names none included (`fieldErrorsOf` answers `[]` for the route's own refusals, which carry only `details.field`), said in the pane as `role="alert"` with the button still there.
- `whySaveIsOff` gives the first that holds, in the order of the type. `unread`: the comparison failed, `reading`: it is on its way. `edits`: the blocking edits above; its line has **Go to field**. `draft`: `useProtocolDraft(…).data?.draft?.status === 'running'`. `same` ("Nothing to save."): the five conditions of "How it behaves", all of them; the query by `sameQuery`, the limits as in Global Constraints; `protocol_fields` missing or null is never `same`.
- The button is `SaveToProtocol` in `protocolSlot`, filled, "Saving to the protocol" while it runs, single flight. Off is `aria-disabled` with `aria-describedby` on the reason, which is always on screen, `same` included; it is never `disabled`, which would drop the focus it holds after a save. Not a manager: the sentence `notManager` and no button.
- **One filled button.** While Save to protocol shows (view `search`, a strategy, `can_edit`), the header's Save is `variant="outline"`: `ProtocolPage` gives `ProtocolHeaderActions` the prop `saveIsSecond`.
- **State of a save.** `useSaveSearch` is called in `ProtocolSearchView`, which stays mounted while the page does; the pane goes with *Start over*.
- **A save that ends out of sight.** When the outcome is not `saved` and the view is hidden, or its page is gone (a ref set on unmount, as `useSearchWrite`), one toast says `leftNotSaved` with a description by kind: `typed`, `clash` → `leftChoose`; `invalid` → `leftRefused`; else `saveFailed`. It names no query text, field value or name of a concept. Its action **Open Search** goes to `searchViewLink` by `guardedNavigate`, with `preventDefault` as in `tellLeft`. Id `search-save-<projectId>`, `duration: Infinity`; it goes when the view shows again, at the next save and at a sign-out. While the page lives, the outcome also waits in the view. `useSaveSearch` awaits `forThisAccount(doc.saveSearch(…))`: after a change of account this outer call is what rejects (`exclusive` answers `failed`), and nothing is told.
- After a save, one `role="status"` line: "Saved to the protocol.", **Go to Sources** (guarded), and when `marks.final` has changes "This change is not yet an amendment." with **Record amendment**. It goes with the next edit of the strategy.
- **Record amendment** reaches the one `useFinalActions`: `ProtocolPage` holds `amendAsked: number`, given to `ProtocolHeaderActions` → `useFinalActions(doc, {goTo, unsaved, amendAsked})`, which opens `amend` when the number grew and it is `amendable` and not `off`. On close the focus goes where it goes today.
- In this task `typed`, `clash` and `strategyChanged` say `saveFailed` in the pane; Task 8 replaces that.

- [ ] **Step 1: Failing tests.**
  - `searchSave.test.ts`: `whySaveIsOff` one row per reason, order of two at once, `same` with all five conditions, then five rows with one of them broken, each on (another query; a databases edit; a stale stored date; another `strategy_version`; `saved_at` null, the query found through the working strategy only), a text strategy with other dates stored is `same`, "with a text strategy an edit of the dates does not block, with concepts it does"; `searchEdits` drops the title and `search_strategy`.
  - `saveToProtocol.test.tsx`: "saves at once and says so" (body equals `{base_version, fields: {}, note: null, keep: [], strategy_version, placement: null}`); "sends only edits of searches, keeps the title edit and the note"; "two presses send one request"; "each reason is said and linked to the button" (`it.each`, "Nothing to save." included); "after a save the button keeps the focus and says Nothing to save."; "the same query with a stale date in the protocol can be saved"; "a kept value set back to the first text is stored, never dropped" (databases read as A, a colleague stores Y, Keep mine whose resend fails, back to A, Save to protocol → A is stored); "a clash found by that step is the answer of this save, and the page shows no notice"; "text typed in the document's strategy field while the save runs stays an edit, without a clash"; "the header's Save is outline while Save to protocol shows, and filled in the document"; "Go to field from an unsaved strategy text opens the document there"; "a refused database opens its field"; "a 422 that names no field is said as a failure"; "a failure is said, without a toast, and the next press works" (a 500, and an answer that cannot be read); "a save that only freezes the row is read again and says Nothing to save." (the same `base_version` before and after, `saved_at` null before); "a clash leaves the page's ledger empty" (no clash notice, no Keep mine); "a reviewer reads who saves; the run is then the filled button"; "a final protocol offers Record amendment, which opens the dialog"; "Go to Sources asks about a title edit".
  - `saveSearchOutOfSight.test.tsx`: "a save that fails after going to the document is said there" (500; the action leads back, where the alert waits); "a save refused after leaving for Sources is said there" (typed text); "neither message holds a word of the query"; "a save that ends well out of sight says nothing"; "after a change of account nothing is told" (both ways of leaving).
- [ ] **Step 2: Run red.** Expected: `saveSearch is not a function`; no button "Save to protocol".
- [ ] **Step 3: Implement. Run green** with `ProtocolPage`, `ProtocolHeaderActions.connect`, `ProtocolFinal`, `ProtocolAmendment`, `StrategyCheckPane`, `ledger`.
- [ ] **Step 4: Gates. Commit** `feat(protocol): save the strategy to the protocol from Search`.

---

### Task 8: When the protocol or the strategy has something else

**Files:** Create `frontend/components/protocol/search/ReplaceDialog.tsx`, `components/protocol/__tests__/saveSearchRefused.test.tsx`. Modify `hooks/protocol/useSaveSearch.ts`, `SaveToProtocol.tsx`, `ProtocolSearchView.tsx`, `lib/protocol/searchSave.ts` + `.test.ts`. Tests use the POST handler of `protocolFixtures.ts` from Task 7, which refuses only what the real server refuses; no test invents a refusal.

**Consumes** (Task 7): `doc.saveSearch({strategyVersion, placement, base, keep})`, whose outcome `typed` gives back the base the request carried and whose `clash` gives the refusal's.

**Interfaces.** Produces:

```ts
// searchSave.ts
/** Whether two saved strategies would write the same: query text (`sameQuery`) and limits with their reasons, never names or notes. */
export function sameSearch(a: StrategyRead, b: StrategyRead): boolean;
export interface HandTyped { key: ProtocolFieldKey; stored: string; next: string }
/** Dates and languages a person typed in the protocol that this save would replace. */
export function handTypedLimits(read: ProtocolRead, strategy: StrategyRead, written: ProtocolQueryRead['written']): HandTyped[];
// useSaveSearch.ts
export interface SaveSearch {
  save(): void;
  /** `limits`: hand-typed dates and languages, asked before anything is sent. `typed` carries the same rows beside the text. */
  question:
    | {kind: 'limits'; base: number; limits: HandTyped[]}
    | {kind: 'typed'; base: number; clashes: ProtocolClash[]; limits: HandTyped[]; canAppend: boolean}
    | {kind: 'clash'; base: number; clashes: ProtocolClash[]}
    | null;
  answer(placement: 'replace' | 'append'): void;
  dismiss(): void;
  changedBy: string | null; // a name, while "… changed the strategy" is on screen
  outcome: 'saved' | 'failed' | null;
}
export function useSaveSearch(doc: ProtocolDocumentApi, draft: StrategyDraft, query: ProtocolQueryRead | undefined, visible: boolean): SaveSearch; // as in Task 7
```

**Rules.**
- **Hand-typed limits, before the first request.** `handTypedLimits(doc.ledger.read, draft.saved, query.written)`: with a concept strategy, for `search_date_from`, `search_date_to` and `language_restrictions` (keys `protocol_metadata.*`), a stored value counts when it is not blank, the strategy has a value there that differs, and it is not the one in `written` (what an earlier save wrote; null when the protocol's text is typed). A limit the strategy does not have never counts: the server then leaves typed text. `protocol_fields` missing or null → `[]`. With rows, `ReplaceDialog` opens and nothing is sent. **Replace** sends the first request, `placement: null`, with the base of the read the rows came from, so that a value changed since is a `FIELD_CLASH`.
- `ReplaceDialog` (`DialogContent size="md"`, `open={visible && question !== null}`; a refusal that comes while hidden waits): per row the field's label, "Now" = `clash.current` as the refusal gave it, or the stored limit, "New" = the query, the limit or the edit that would be written; blank = "Empty". Title `typedTitle` for `typed`, else `clashTitle`. Footer: Cancel; for `typed` with `canAppend` **Keep the text and add the query** (outline); **Replace** (primary).
- **After `typed`**, Replace and Keep the text and add the query repeat with the base of the FIRST request (Task 7 gives it back; the ledger may have adopted a newer read by now), `placement: 'replace'` or `'append'`, and `keep` naming the text shown. The refusal's own base is not used: it would make every other change of a colleague count as seen, and overwrite it. If the server then answers `FIELD_CLASH`, the second dialog shows those fields.
- **After `clash`**, Replace repeats with the base of that refusal and `keep` = everything shown so far, one entry per key, the newest. The placement chosen is carried. A clash with other values than those shown opens the dialog again with the new ones. A second `typed` after `append` (a text over 200,000 characters always ends here) reopens the dialog with `canAppend: false`.
- Cancel sends nothing, changes nothing, gives the focus back to Save.
- `strategyChanged`: read the strategy again (`queryClient.fetchQuery({...strategyQueryOptions(…), staleTime: 0})`: the app's default of five minutes would answer the old one from the cache; the `ensureQueryData` of Task 5 keeps the default). `sameSearch` with the one on screen at the press → send once more with the new number and the same base, placement and `keep`, once only; no limit is asked about again, because `sameSearch` compares the limits. Not when the page is gone: that is told by the toast of Task 7. Else, or on a second `STRATEGY_CHANGED`: the new strategy is on screen and `strategyChanged` is said as `role="alert"` with `updated_by_name ?? strategy.conflictSomeone`. A failed read: `failed`.

- [ ] **Step 1: Failing tests.**
  - `searchSave.test.ts`, "sameSearch": same text and limits with another reused source → true; the same text with line breaks around it → true; another reason of a limit → false; another end date → false; other text → false.
  - `searchSave.test.ts`, "handTypedLimits": blank stored → none; equal to the new → none; equal to `written` → none; typed and different → the row; `written` null (typed text) → the row; no such limit in the strategy → none; text strategy → none; `protocol_fields` missing, and null → none.
  - `saveSearchRefused.test.tsx`: the test of `STRATEGY_CHANGED` runs under the app's `queryDefaultOptions`, else it cannot see a cached answer; "typed text is shown beside the query, and nothing is written before the choice"; "Replace over typed text speaks for the first request" (page read at 3, refusal at 4: body `base_version: 3`, `placement: 'replace'`, `keep` = the text shown); "databases and text both changed since the read: Replace asks about the databases too" (an unsaved databases edit; second dialog with the colleague's databases, nothing written yet; Replace → `base_version: 4`, `placement: 'replace'`, `keep` of both; 3 POSTs); "the same with a clean page, which has adopted the newer read" (a colleague's dates); "Keep the text and add the query sends append"; "append refused again offers Replace only"; "hand-typed dates are asked about before anything is sent" (a handler that would answer 200: dialog with Now and New, 0 POSTs; Replace → 1 POST; Cancel → 0 and the focus on Save); "dates an earlier save wrote are replaced without a question"; "hand-typed dates stand beside a typed text too"; "without protocol_fields nothing is asked"; "a refusal that comes while the document is on screen opens no dialog there, and waits in Search"; "a clash after Replace asks again and keeps the placement"; "Cancel returns the focus and writes nothing"; "a strategy that changed is sent again only when query and limits are the same" (two cases: 2 POSTs with the new number; 1 POST and "Ana changed the strategy. Read it and save again."); "a second change is not chased" (2 POSTs, then the sentence); "the page's own edits outlive every answer" (title edit, note).
- [ ] **Step 2: Run red.** Expected: no dialog; `sameSearch` and `handTypedLimits` not found.
- [ ] **Step 3: Implement. Run green** with `saveToProtocol.test.tsx` and `saveSearchOutOfSight.test.tsx`.
- [ ] **Step 4: Gates. Commit** `feat(protocol): a save from Search asks before it replaces`.

---

### Task 9: End to end, docs, and the browser

**Files:**
- Create: `frontend/e2e/flows/search-planning.ui.e2e.ts`, `frontend/e2e/_fixtures/pubmed-route.ts`.
- Modify: `e2e/flows/shell-frame.ui.e2e.ts`, `protocol-final.ui.e2e.ts`, `protocol-word.ui.e2e.ts`, `protocol-board.ui.e2e.ts`, `protocol-draft.ui.e2e.ts`; `docs/superpowers/design-system/sidebar-and-panels.md`, `docs/reference/current-strategy.md`.

**Interfaces.** Produces `pubmedRoute(page: Page, answers?: {count?: number}): Promise<{runs: unknown[]}>`: `page.route` over `**/searches/pubmed/check`, `**/searches/pubmed`, `**/search-strategy/term-counts`, `**/search-strategy/known-articles` and the MeSH reads; any other call to PubMed fails the test. The strategy, `/protocol/search` and `/search-strategy/protocol` are the real API. Consumes `onlyThisMachine`, `draftRoute`, `createProject`, `removeMade`, `loginViaUi`, `settled`, `setBarWidth`, `barFaults`.

- [ ] **Step 1: Write the flow** `search-planning.ui.e2e.ts`:
  - "build, save to protocol, and the start box is still offered": empty project → `G` `F` → "Build a search" → concept and term → "Saved" → total from the stub → databases in the panel → **Save to protocol** → "Saved to the protocol.", "Same as the protocol", "Nothing to save." → sidebar Research question → start box → its "Fill it in myself" → Searches holds the query and "Same as the working strategy".
  - "a text and a date typed in the protocol are asked about": the API writes `search_strategy` and `search_date_from`; the strategy has a limit from another date. Save → dialog with the date, no POST yet → **Replace** → dialog with the text, the date beside it → **Keep the text and add the query** → the document holds the strategy's date, and the text, then the query, with "Same as the working strategy" under it.
  - "a run stays, and Go to Sources asks about a title edit": title edit unsaved, Run → "Search saved", title still edited; Go to Sources → question → Keep editing.
  - "the old link opens Search": `?tab=search&searchTab=strategy` → `protocolTab=search`; `?tab=search&searchPanel=paste` → the paste panel in Sources.
  - "a viewer reads": no Save, no Edit, "Only reviewers and managers can check PubMed.", no request to the check route.
  - Each test also checks with `console-errors.ts` and that no term is in `page.url()`, `localStorage` or `sessionStorage`.
- [ ] **Step 2: Change the existing flows.** `shell-frame`: `["Search", "search"]` → `["Sources", "search"]`; "every sidebar entry opens" stays at 13 entries, with Search under Planning. `protocol-final` and `protocol-word` sweep once more on the Search view at their width lists (one state each: final with changes; the previous API): fill Title in the document, press the **Search** view tab while the bar is wide, then sweep. Never `page.goto` there: it drops the edit, and the header's Save with it. `protocol-final`'s `sweep` opens the page and fills Title itself, so it gets a parameter for the view; `protocol-word`'s does not, so the press goes between `open()` and `sweep`. `protocol-board`: going board → Search → board keeps the text. `protocol-draft`: a new test "Search opens the view and keeps a draft running", with its own `entry` (the one there is local to another test); `/^Search/` names one entry only since the child is called Search and Review's is Sources. Unchanged, must pass: `protocol.ui` "old links land on their heading" (heading "Searches"), `protocol-texts`.
- [ ] **Step 3: Run.** `npm run test:e2e:local -- search-planning shell-frame protocol`. Expected: all pass. A failure of the app is fixed in the owning task's files with a unit test first.
- [ ] **Step 4: Docs.** `sidebar-and-panels.md`: the nest is Research question, Eligibility, Search, Methods, Registration; Search opens a view; `G F` in the shortcut table; Sources has none. `current-strategy.md`, which already describes the protocol's query: add only where the strategy is edited and how Save to protocol is reached. Run `bash scripts/docs/check-frontmatter.sh`. Expected: "Frontmatter check passed for all tracked docs."
- [ ] **Step 5: Browser check** with the `design-review` skill, a screenshot of each: Search view with concepts, with text, start screen, viewer; panel; menu; both dialogs; after-save line on a final protocol; Sources; the document's Searches section.

  | Where | Look at |
  |---|---|
  | desktop 1440 and 1024 | 1440, and 1024 with the sidebar folded: two columns, the results pane sticks inside the view and its end can be reached. 1024 with the sidebar open: one column, results above. Both: one filled button, with a databases edit unsaved too; sidebar row Search marked |
  | 390 | one column, no sideways scroll, targets 44 px, panel and dialogs fit with their footer |
  | dark | text and muted text, line of the state, dialogs |
  | keyboard | `G F`, Tab order plan line → workspace → results, Edit → Done, menu, dialogs, focus back each time |
  | reader (VoiceOver) | each change of the state line and the after-save line spoken once; why Save is off is read with the button |
  | viewer role | everything readable, no Edit, no Save, "Only reviewers and managers can check PubMed." in the results pane, "A manager saves this to the protocol." |
  | reviewer role | limits editable, databases not, Run filled, no Save |

- [ ] **Step 6: Gates**, `npm run test:run`, and **commit** `test(search): build a strategy and save it to the protocol, end to end`.
