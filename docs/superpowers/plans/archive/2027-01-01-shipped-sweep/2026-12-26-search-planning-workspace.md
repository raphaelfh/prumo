---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-27
---

# Search in Planning (slice `workspace`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1187.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reviewer builds a strategy one concept at a time, with one box to add terms, sees what each concept brings, records a peer review, and works on a phone without losing sight of the total.

**Architecture:** The strategy components of `components/search/strategy/` are reshaped in place. All that a concept holds unsaved lives in its `ConceptBlock`, which stays mounted when closed, so its header can say it. Which concept is open is one id in `StrategyView`, above the key that remounts the list. Counts come from one hook over the existing route; the peer review is a field of the strategy document and goes with its autosave.

**Tech Stack:** React 19 with React Compiler, TanStack Query, shadcn/Radix, Tailwind v4 container queries, Vitest with MSW, Playwright. No new library, no backend change.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`: 4.1 (Left, narrow layout), 4.4 (half-typed text), 4.6, R10, R11 (as amended 2026-12-27), section 5 row `workspace`. Layout: `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query/.superpowers/search-redesign/src.html` and `decision.md`, without the colours.

## Global Constraints
- **Rulings after `place` was built (they win over the text below).** 
  - The items of the menu **Add a limit** (`LimitsSection.tsx`) get `[@media(pointer:coarse)]:min-h-11` in Task 6, as in `ProtocolState.tsx`.
  - `pubmedRoute`: add `**/api/v1/projects/*/searches/pubmed/**` to `OUTSIDE` (whichever of `workspace` and `titles` is built first), so that an unknown PubMed route fails the test; the specific routes are registered later and answer first.
  - End-to-end runs on this machine use the installed browser through `pw.local.config.ts`, `e2e-env.sh` and `e2e-up.sh` of the rollout ledger (`.superpowers/ledgers/2026-12-26-search-planning-rollout/e2e/`), copied into the slice's workspace; never a download.
- **Rulings of the final review (they win over the text below).**
  - A figure is `earlier` also beside an unsaved edit that changes what it is about: `count` by the concept's own terms, `without` by the other concepts and the limits. A rename or a reason dims nothing.
  - The peer-review form says every change it finds, the review and the query, in one alert. What it was opened on moves on only for what it looked at.
  - After a 409 on the counts, **Count again** is off with `countClosedReading` while the other version is read, and on again if that reading fails.
  - Keywords never show beside MeSH headings. With text in the box they stand under `keywords`; both lists have a name. Keywords that differ only in case or spaces show once, as first written.
  - `nearbyHelp` is a line on screen while **Add as nearby words** is offered.
  - The names of a heading go as another heading is asked. "MeSH gives no other name to add." after the last one was added is accepted.
  - A closed concept says `closedBox` when its empty box holds a problem, and `closedNames` when names from MeSH wait. A lookup that found no name is not said there.
  - **Use the protocol's strategy** keeps the current peer review; when there is none, the one frozen in the protocol's document stays.
- **Start gate.** Slices `server` and `place` are in `origin/dev`, and `dev` is merged into this branch: `test -f frontend/components/protocol/search/ProtocolSearchView.tsx && test -f frontend/e2e/_fixtures/pubmed-route.ts && grep -q "ConceptCountsRequest" frontend/types/api/schema.d.ts` exits 0. Else stop.
- **Before Task 1**, copy this plan and the spec from `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query` over the same paths here, then see that "Checked against the code of `place`" below still holds.
- Work only in this worktree. `npm ci --prefer-offline` if `node_modules` is empty. Never a bare `git stash`. The local database is shared: never `make db-fresh` or `reset-db`, no migration. Never print `backend/.env`.
- One PR to `dev`. Every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and names no model.
- **Privacy.** No query, term, concept name, reviewer name or note in a URL, a log, a query key, a toast id or browser storage.
- No call to the real PubMed, MeSH or a model in any test.
- Text on screen goes through `t(ns, key)`, `fill` for placeholders; a person's own text is put in with a function (`.replace('{{x}}', () => text)`), so a `$` is not read as a pattern. New copy goes to `lib/copy/strategy.ts`. A key or export lands with its first use and goes with its last, in the same task (knip at zero in two modes).
- React Compiler: no `try/finally`, no `throw` inside `try` in hooks or components; destructure `*Ref` props. Services return `ErrorResult<T>`.
- No file above 800 lines. `SuggestTerms.test.tsx` has 788: change its lines, add none; new tests go to new files.
- Icon-only controls are `IconButton`. No height or padding class on a `Button`: it is painted under 44 px and reaches 44 px by its `after:` box (`COARSE_HIT`, `ui/touch.ts`), and that hit area is what counts. A link in a line of text reaches it the same way: `relative inline-block` plus `COARSE_HIT`, as in `ExistingReviews.tsx`. Rows that are pressed (the concept header, the items of the term menu: `ui/dropdown-menu.tsx` has no coarse rule) carry `[@media(pointer:coarse)]:min-h-11`, and so do the text boxes this plan adds or moves (Add a term, Concept name, Reviewer, Reviewed on, Note): `Input` and `Textarea` have no coarse rule of their own, and this is the class the design system uses for a 44 px row. Filled buttons: none is added here; Save to protocol and Run keep what `place` gave them.
- **No colour.** The position chip is neutral (`bg-muted text-foreground`); hues are slice `colour`.
- Every portal of this view (menu, dialog) is open only while `visible`.
- **A test names the place it reads.** The bar of Task 6 repeats what the pane says of the total, and each concept group holds more than one `role="status"`. So a sentence on the total is read inside the pane (`within(screen.getByRole('complementary'))`), and a status by its own container, never by role alone in a group. No sentence on screen is dropped for a test.
- Before a label changes: `grep -rnE "<label>" frontend/e2e frontend/test frontend/components --include='*.ts*'`.
- **Out of scope:** colour, records (`titles`), Run and Sources (`sources`), limits and the plan panel (done by `place`).

**Gates**, before every commit, from the worktree root:

```bash
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

Expected: exit 0 and no line with `FAIL`. Never `scripts/fitness/run_all.sh`. "Run red" and "run green" mean `npm run test:run -- <the files of the task>`; green = all pass. Commit = `git add` of the files named, then the message plus the trailer.

### Files shared with slice `titles`, which runs beside this one

| File | `titles` | `workspace` (this slice) |
|---|---|---|
| `StrategyCheckPane.tsx` | "Checking PubMed", Run only when not failed, `<PubmedRecords>`, prop `visible` | Task 6 only: classes of the `aside`, prop `paneRef`. Nothing inside it |
| `PubmedCredit.tsx` | not touched | Task 6: the hit area of its link |
| `StrategyCheckPane.test.tsx` | sentences of the total, the privacy line | labels of the box and the row menu; the two layout tests and their `ResizeObserver` stub; two failure tests read inside the pane |
| `StrategyView.tsx` | passes `visible` to the pane | open concept, counts, peer review, bar |
| `useStrategyCheck.ts` + test | keeps the last answer after a failure | read only; the test's `removeTerm` helper and box label |
| `lib/copy/strategy.ts` | `checkingPubmed`, `nothingToCheck`, `sentToPubmed`, records keys | the keys of the tables below; `nothingToCheck` is not touched |
| `lib/query-keys/screening.ts`, `test/helpers/searchHarness.tsx` | a records key; `records`, `hold('records')` | `conceptCounts`; `concepts`, `hold('concepts')`, two helpers |
| `search-planning.ui.e2e.ts`, `pubmed-route.ts` | one case; answers `/records` | labels, one case; answers `/concept-counts`, which leaves the list `OUTSIDE` |
| `types/api/*` | regenerated | not touched |

**The second to merge** takes `dev` in, runs all gates again, and does what needs both in the tree:
1. The 390 px check (Task 7).
2. The bar says `strategy.checkingPubmed`, as the pane then does, instead of `search.checking`.
3. The tests of `titles` that read the total from the whole screen are scoped to the pane: `StrategyCheckPane.test.tsx` "a check that fails keeps the last total" and "while the total is asked it says Checking PubMed".
4. A new test in `StrategyNarrow.test.tsx`, "a check that fails keeps the last total in the bar too": 812, an edit, a 502 → bar "812 records · earlier", dimmed.
5. In `StrategyCheckPane.tsx`, both `visible` (`titles`) and `paneRef` (this slice) stay in the prop list and in the destructuring; `const pane = useRef` goes and `outdatedId` stays. The rule of an outdated total is `isOutdated` of `useStrategyCheck.ts`, for the pane and the bar. `counts` has `closed`.
6. `StrategyNarrow.test.tsx`, "the bar: %s", row "the first check": `Checking...` becomes `Checking PubMed` (with item 2).

If `titles` is second, the PR text of this slice hands it the list.

### Checked against the code of `place` (its branch at `7ec484e0`, 2026-12-27)
1. Yes: `ProtocolSearchView` wraps all in that `div hidden={!visible}`. It also holds a `role="status"` line on limits not kept, and its `ref={container}` with `outline-hidden` is where the focus goes when the strategy is asked for. Task 6 splits the div; ref and class stay on the scroll pane.
2. Yes, all four, and the `it.each` with both rows.
3. Yes: publication type and humans, after the concepts, under the heading "More limits" (a viewer reads all four kinds under "Limits"). Nothing to do here. The alert on unread suggestions stands between concepts and limits, and stays there.
4. Yes. `replace` also raises `restarts`, the key of `LimitsSection`.
5. Yes, both.
6. `RegisterPanel`: none, and it is not touched here. `RegisterPanelOrder`: "waits for the save under way, then checks its version" and "stays closed over a save that found another version" press "Remove wheeze", a term of the first and only concept.
7. Yes.
8. None reads a sentence on the total, or a status of a concept group, from the whole screen. The e2e reads the total as `/^1,234 records on /`, which the bar does not say.

Also seen: menus of this view use `ViewMenu` (`components/search/strategy/ViewMenu.tsx`), which closes for good as the view is hidden; `ConceptList` already gets `visible`; `strategyRead` of the harness already gives `protocol_fields`.

If `dev` differs from this when Task 1 starts, adapt the step that names it and write it in the PR text; stop only if 1, 2 or 4 is gone.

## Review Focus
1. **Closing a concept loses or silences work.** Pinned by "what is half typed survives closing and is said in the header", "a suggestion that arrives in a closed concept is said there" and "a closed box still asks before leaving" (Task 3).
2. **The wrong concept is open, or the focus is dropped,** after a merge, removal or undo. Pinned by "the open concept is kept by its id when another version reorders and renames" and "removing the open concept opens its neighbour, whose header has the focus" (Task 3).
3. **A figure of another query is read as this one's, or counting eats the person's quota.** Pinned by "a late answer of an earlier query never shows", "one request at a time, none after a refusal" and "a rename or a review asks nothing again"; a figure PubMed did not give is never kept as an answer: "a missing figure is asked again" (Task 4).
4. **A peer review stops the autosave or strands an older prumo.** Pinned by "without a review the document is version 1 and has no key", "a server before peer review offers no form", and "a note ending in a new line is sent trimmed, in one PUT", without which the autosave never ends (Task 5).
5. **The one box loses what two boxes did:** a late MeSH answer, a double add, a stolen focus. Pinned by the MeSH tests carried over one by one and "Enter while MeSH is asked adds nothing" (Task 1).
6. **A colleague's review is replaced unseen, or a review is tied to a query nobody read.** Pinned by "a review a colleague saved while the form was open is not replaced unseen" and "a query that changed while the form was open is not recorded as the one reviewed" (Task 5).

## How it behaves, and what we decide
- **One open.** On arrival the first concept is open. Pressing a header opens it and closes the other; pressing the open one closes it. A new concept, **Use X** and **Undo** open theirs. Kept by id, in the memory of the view only: hiding and showing the view keeps it, leaving the page forgets it. An open id that is no longer in the document (a colleague removed it, Start over) means the first one.
- **In sight.** Opening a concept closes a longer one above it, and the pressed header could jump off the screen. After a press, Use X, Undo or a removal, the header of the concept that opened is kept inside the scroll pane, moved as little as needed and without animation. Arrival and another version scroll nothing.
- **Closed** is the `hidden` attribute on the panel: everything stays mounted, nothing in it is reached by Tab or reader.
- **Header:** `h3 > button[aria-expanded][aria-controls]` with chip, name, "3 terms", figure, chevron. Under it, outside the button, one `role="status"` line that is always mounted, empty while open, and tied to the button by `aria-describedby`.
- **What the line says when closed**, each only when true, joined by " · ", in this order: Name not saved; Term not added; Looking up in MeSH; Choose a MeSH heading; Add a term needs a look; Names from MeSH; Suggesting; N suggestions; No other term suggested; Suggestions need a look (unread, refused, failed, or a choice not recorded). A refused text is "Term not added": it is still in the box.
- **The box.** Enter adds the text as a phrase. While it has text, the ways to add stand under it as plain buttons: they are reached by Tab, by Down from the box, and by touch. With no text, the keywords of the protocol are behind one button. A pasted list or query becomes one line, as today, and is refused with today's reasons, still in the box.
- **Nearby words** is offered only for a text that can be nearby (two words or more, no `*`): the refusal sentence goes.
- **Keywords:** those the concept does not have; with text in the box, only those that contain it, in any case.
- **MeSH** works as today, on the text of the one box. Escape closes headings, then the keywords, and leaves the text.
- **Synonyms** are not stored, so the term menu asks MeSH for the heading again. The list shows under the box, where they show today after an add.
- **Whose figures.** An answer belongs to the query text it was asked for (kept in memory, never in a key). An answer for the present saved query is current; for another it is dimmed and says "earlier"; one that arrives for a query that is no longer saved is dropped.
- **A figure missing.** The server answers 200 with null when PubMed failed. Such an answer is shown but not kept: **Count again**, or coming back, asks the server. `without` is missing only when three or more concepts have a term.
- **Quota.** Counting spends the person's own 60 a minute, shared with the counts of terms. A 429 stops the concepts still to count and is said once, in one line under the concepts, never in a toast nor per concept. **Check again** and **Count again** stay as they are, and the next saved query is asked as always.
- **Peer review** is one record. It keeps the query as saved when it was recorded. Editing name, date or note keeps that query; **Record a new review** takes the present one.
- **The peer-review form** remembers what it opened on: the saved row and the review stored. When Save finds another review, or for a new review another saved query, nothing is written: the text typed stays, the newer review or a sentence is shown, and Save is asked for again, which then takes the present one. The person's own edit of the query counts too. Any other change in between (a rename, a limit, a note) does not stop it.
- **Date of a review:** the browser refuses a date after the person's own today. The server's margin of one day is for time zones only.
- **A message never covers the bar.** While the bar shows, messages stand above it; everywhere else they stay where they are.
- **Taking the other version, or the protocol's strategy,** starts the concept boxes again, as today: a term half typed there goes. The peer-review form and a half-written source stay.

### Copy (`strategy`, exact)

| Key | Text | Task |
|---|---|---|
| `addTerm` | Add a term | 1 |
| `waysToAdd` `moreWays` | Ways to add · Press Down for more ways to add. | 1 |
| `addPhrase` `addNearby` `lookUp` | Add as a phrase · Add as nearby words · Look up in MeSH | 1 |
| `termOptions` | Options for {{term}} | 2 |
| `withoutNarrower` | Without narrower headings | 2 |
| `synonymsFound` `synonymsNone` | Other names of {{heading}} are under Add a term. · MeSH gives no other name to add. | 2 |
| `termsOne` `termsMany` | 1 term · {{n}} terms | 3 |
| `closedName` `closedTerm` `closedLooking` `closedHeadings` | Name not saved · Term not added · Looking up in MeSH · Choose a MeSH heading | 3 |
| `closedSuggesting` `closedOne` `closedMany` `closedNothing` `closedProblem` | Suggesting · 1 suggestion · {{n}} suggestions · No other term suggested · Suggestions need a look | 3 |
| `recordsOne` `recordsMany` `earlier` | 1 record · {{n}} records · earlier | 4 |
| `alone` | alone, without the limits (read out, not drawn) | 4 |
| `without` `withoutNotCounted` | Without this concept: {{records}} · Without this concept: not counted | 4 |
| `closedBox` `closedNames` `meshHeadings` `countClosedReading` | Add a term needs a look · Names from MeSH · MeSH headings · The strategy was changed elsewhere and is being read again. | final review |
| `countsQuota` | Too many counts. Wait a minute, then press Count again. | 4 |
| `review` `reviewHelp` | Peer review · Optional. Somebody else reads the query before it is run. | 5 |
| `addReview` `newReview` `editReview` `removeReview` | Record a review · Record a new review · Edit · Remove the review | 5 |
| `reviewer` `reviewedOn` `reviewNote` `saveReview` | Reviewer · Reviewed on · Note (optional) · Save (Cancel is `common.cancel`, Copied is `strategy.copied`) | 5 |
| `reviewedBy` `reviewedEarlier` | Reviewed by {{name}} on {{date}} · Reviewed on an earlier query | 5 |
| `needReviewer` `needReviewDate` | Write who reviewed it, in 200 characters or fewer. · Write a date that is not in the future. | 5 |
| `reviewChanged` | This review was changed elsewhere. Read it, then press Save again to replace it. | 5 |
| `reviewGone` | This review was removed elsewhere. Press Save again to record yours for the present query. | 5 |
| `reviewQueryChanged` | The query changed after you opened this form. Read it, then press Save again. | 5 |
| `copyForReview` | Copy for review | 5 |
| `seeThem` `noTotal` | See them · No total yet | 6 |

`conflictSameQuery` names it too (5): "…known articles, reused sources or the peer review. …". The rest of the sentence stays.

### Mixed versions
- **New web, old server.** Without the counts route (404 without envelope, or 405: `isRouteMissing`) no figure of a concept shows and nothing is asked again. A saved read without the key `protocol_fields` comes from a server that refuses version 2, which would block every later autosave: then no review can be recorded, while Copy for review works. The version-1 document is the one it reads.
- **Old web, new server.** It spreads the document it read, so a review and `version: 2` go back as they came (`strategyDocument.test.ts` pins it). Without a review the document has no new key.

## Requirement map

| Sentence of the spec | Test | Task |
|---|---|---|
| **Must be proved:** closed concept keeps typed text | "what is half typed survives closing and is said in the header" | 3 |
| **Must be proved:** suggestion arriving in a closed concept | "a suggestion that arrives in a closed concept is said there" | 3 |
| **Must be proved:** keyboard | "Down and Up walk the ways to add, Escape gives the box back" (1); "the menu works by keyboard and gives the focus back" (2); "Tab goes from header to header past a closed concept" (3); e2e "by keyboard alone" (7) | 1, 2, 3, 7 |
| the opened header stays in sight | "the header that was pressed is kept in sight"; phone case of the e2e | 3, 7 |
| one open at a time, closed stay mounted; what the closed header says | `it.each` "closed, it says: %s" | 3 |
| header: number, name, terms, records alone | "the header has number, name, terms" (3); "the header says the records alone" (4) | 3, 4 |
| one box: phrase (Enter), nearby, MeSH, keywords | the four tests of the same words | 1 |
| term menu: exact/nearby, narrower, synonyms, remove | "a phrase is switched…", "narrower headings go off and on", "synonyms of a heading already there", "Remove…" | 2 |
| Suggest terms as today | `SuggestTerms.test.tsx`, labels only | 1, 2 |
| three or more: "Without this concept: N" | "Without this concept shows from three concepts with a term" | 4 |
| R10: a missing figure is asked again; the quota is said once | "a missing figure is asked again: %s"; "a spent quota is said once, and stops nothing else" | 4 |
| then Add a concept, more limits, Reused strategy, Peer review | "the sections stand in the order of the spec" | 5 |
| Copy for review | "Copy for review copies plain text and says so" | 5 |
| R11: never blocks, changes no query, earlier query | "a review half written stops neither the save nor the run"; "Reviewed on an earlier query" | 5 |
| R11: never replaced unseen; date not after today | the two tests of Review Focus 6; "without a name, or with a date after today, it says why and saves nothing" | 5 |
| 4.4: half-typed text, peer review included | "a closed box still asks before leaving" (3); "a review half written asks before leaving" (5) | 3, 5 |
| own scroll pane, pane sticks and is measured from it | existing "…never taller than the view" and "the results pane is measured from the view" (`place`), only the breakpoint in the class changes | 6 |
| below 56 rem results under the concepts; bar below the pane keeps the total with See them | "the results follow the concepts at every width"; "the bar stands outside what scrolls"; "See them…"; e2e at 390 | 6, 7 |
| a message and the bar never cover each other | "messages stand above the bar while it shows"; phone case of the e2e | 6, 7 |
| touch targets 44 px by their hit area, text boxes 44 px high | "the items are 44 px high on touch" (2); "the link of the PubMed notice has the touch hit area" (6); phone case of the e2e | 2, 6, 7 |
| 4.6: total dimmed, failed, viewer | "the bar: %s" | 6 |
| 4.6: a viewer reads all, checks nothing | "a viewer opens and reads every concept, and nothing is asked" | 3, 4 |

---

### Task 1: One box to add a term
**Files:** Under `frontend/`. Create `hooks/search/useTermBox.ts`, `components/search/strategy/AddTermBox.tsx`, `test/components/AddTermBox.test.tsx`. Modify `ConceptBlock.tsx`, `ConceptList.tsx`, `TermRow.tsx` (takes `MatchAs` in, not exported, until Task 2), `lib/search/strategyDocument.ts`, `lib/copy/strategy.ts`. Delete `AddTerm.tsx`, `MeshPicker.tsx`. Test, modify: `ConceptList`, `StrategyCheckPane`, `StrategyNotSaved`, `SuggestTerms`, `StrategyOutOfSight`, `RunOutlivesPanel` (all `.test.tsx` in `test/components/`), `test/useStrategyCheck.test.tsx`, `test/strategyDocument.test.ts`; in `components/protocol/__tests__/`: `protocolSearchView`, `protocolSearchStates`, `protocolState`, `protocolStateKept`, `saveSearchWaiting`, `limitsHeld`; the label in `e2e/flows/search-planning.ui.e2e.ts`.

**Interfaces.** Consumes `useFindHeadings`, `useMeshHeading`, `useUnfinished`, `SynonymList`, `Choice`. Produces:

```ts
// useTermBox.ts: all the box holds; called by ConceptBlock, so that it outlives any drawing of it
export interface TermBox {
  text: string; write(text: string): void;           // oneLine; a change drops the lookup under way, as today
  problem: {text: string; invalid: boolean} | null;
  pending: boolean;                                    // MeSH is being asked
  status: string | null;                               // looking, found
  headings: string[] | null; synonyms: string[] | null;
  add(kind: 'word' | 'nearby'): void; addKeyword(keyword: string): void;
  lookUp(): void; pick(heading: string): void;
  closeHeadings(): void; dismissSynonyms(): void;
}
export function useTermBox(projectId: string, options: {
  disabled: boolean; boxRef: RefObject<HTMLInputElement | null>; rootRef: RefObject<HTMLElement | null>;
  onAdd: (term: Term) => boolean; onUnfinished: OnUnfinished;
}): TermBox;
// AddTermBox.tsx
interface AddTermBoxProps { box: TermBox; concept: Concept; keywords: string[]; disabled: boolean; reasonId?: string;
  boxRef: RefObject<HTMLInputElement | null>; rootRef: RefObject<HTMLDivElement | null> }
// strategyDocument.ts
export function termProblem(text: string): TermProblem | null; // `kind` and 'nearby' go
```

**Rules.**
- The lookup is moved, not rewritten: under three characters it is asked as it is; single flight; the box is read-only while asked and holds the focus; a late answer moves the focus only when the person stayed; the problem mapping stays. An added heading clears the text and offers its synonyms.
- Enter adds a phrase also while headings show. While `pending`, Enter and every way to add do nothing.
- The box counts once in `onUnfinished`, while its trimmed text is not empty.
- The root of `AddTermBox` carries `data-term-box`; it holds the box, the ways, the messages and the one always-mounted `role="status"` line of the lookup.
- Ways to add: `role="group"` named `waysToAdd`, shown while the text is not blank; first button is the `type="submit"` of the form. `nearbyHelp` describes **Add as nearby words**. The box is described by `moreWays` (`sr-only`) only while they show. Down from the box goes to the first, Down and Up walk them, Up from the first and Escape go back to the box.
- With a blank text and keywords left, one ghost button `keywords` with `aria-expanded` opens them. Each keyword uses `Choice`, named "Add {{term}}" (`addSynonym`); pressed, the focus goes to the next one, then the previous, then the box. A keyword that is refused says why in the box's own alert.
- At 100 terms or in a conflict the box is read-only, every way is disabled and `termsFull` describes the box, as today.
- `ConceptList` loses the keyword block and its state `refused`; it gives `page.keywords`, each once, to every block.
- Copy keys that go: `addWord`, `findHeading`, `addKeywordTo`, `nearbyRefused`. `add` stays (`Choice`, sources).

- [ ] **Step 1: Failing tests** in `AddTermBox.test.tsx` (helper `box(scope)` = textbox "Add a term"):
  - "Enter adds the text as a phrase and empties the box": saved `[{kind: 'word', text: 'heart attack'}]`, box empty and focused, exactly one textbox besides "Concept name" in the concept.
  - "a phrase is added as nearby words"; "one word or a wildcard is not offered as nearby words" (`it.each` `asthma`, `heart fail*`: no such button, Add as a phrase there).
  - "Look up in MeSH asks with the text of the box, and typing asks nothing" (0 requests, then 1 with `{text}`).
  - "a keyword goes in only when it is pressed, from an empty box too"; "with a text only the keywords that hold it show"; "a keyword the concept has is not offered"; "a refused keyword says why".
  - "Down and Up walk the ways to add, Escape gives the box back" and the text is still there.
  - "Enter while MeSH is asked adds nothing": held answer, Enter, 0 terms; answered, heading picked, 1 term.
  - "a pasted list stays in the box as one line": paste `a\nb` → value `a b`; over 200 characters → "Use 200 characters or fewer.", nothing added; a pasted query with quotes → "Leave out quotation marks and square brackets.", text there.
- [ ] **Step 2: Existing tests that change.**

  | File, test | Fate |
  |---|---|
  | `ConceptList` helpers `wordBox`, `meshBox` | one helper `termBox` = "Add a term"; a MeSH search is type, then "Look up in MeSH" |
  | `ConceptList` "a heading is added…", "a made-up heading…", "synonyms are offered…", "a word with a quotation mark is refused with the reason", "it says that a heading goes to…", "typing sends nothing to MeSH", "with MeSH down…", "a heading answered late…", "a lookup started with the find button…", "a heading lookup that fails…", "after Escape during a pick…", "the MeSH box is described…", "long headings…", "long synonyms…", "a short one stays a button…" | stay, through the helper; "picker" in two names becomes "box" |
  | `ConceptList` "a status line says that a lookup runs and what it found" (`people.getByRole('status')`) | the line is read with a helper `boxStatus(scope)`: the status inside `termBox(scope).closest('[data-term-box]')`. The group gets a second status in Task 3 |
  | `SuggestTerms` "waiting is told, and the button waits", "nothing to suggest" | stay: they find the line by its text, then its own `[role="status"]` |
  | `ConceptList` "a keyword goes in only when it is pressed", "a phrase is added as nearby words", "one word or a wildcard cannot be added as nearby words, with the reason" | move to `AddTermBox`, as above |
  | `ConceptList` "a long concept name wraps in the menu of a keyword, which is drawn outside the view" | deleted: the menu is gone |
  | `ConceptList` "long keywords and unused concept names are read whole", "at 100 terms the add controls of the concept say why", "a viewer sees names and terms with no control", "a name cleared and a term half typed stay…", "a space at the end of a name stays…", "a name too long stays…", "the MeSH credit is shown" | stay, new names of controls where they name one |
  | `StrategyNotSaved` `addWord`; row `a MeSH search` of "%s half typed asks before leaving…" | new label; the row goes, because it is the same box |
  | `StrategyCheckPane` :94, :110; `useStrategyCheck` :123; `SuggestTerms` "waits for the save without a word…", "results do not take the focus"; `StrategyOutOfSight` :114; `RunOutlivesPanel` :295; `protocolSearchView` :39; `protocolState` :196; `protocolStateKept` :56; `saveSearchWaiting` :113; `limitsHeld` :116, :183; the e2e :94 | new label only |
  | `protocolSearchStates` :74 (a viewer has no such box) | new label: with the old one it would pass for nothing |
  | `limitsHeld` "%s closes, and does not come back by itself", row `of a keyword` | the row goes with its menu, and the `keywords` option of that call; Task 2 has the same test for the menu of a term |
  | `SuggestTerms` "a candidate typed by hand meanwhile goes" | types, then presses "Add as nearby words" |
  | `strategyDocument.test.ts`, `termProblem` | one argument; the nearby rows go to `canBeNearby` |

- [ ] **Step 3: Run red.** Expected: `Unable to find an accessible element with the role "textbox" and name "Add a term"`.
- [ ] **Step 4: Implement. Run green.** `grep -rnE "Add a word or a phrase|Find a MeSH heading|AddTerm'|MeshPicker" frontend --include='*.ts*'` finds nothing.
- [ ] **Step 5: Gates. Commit** `feat(search): one box adds a phrase, nearby words, a heading or a keyword`.

---

### Task 2: The menu of a term
**Files:** Create `components/search/strategy/TermMenu.tsx`, `test/components/TermMenu.test.tsx`. Modify `TermRow.tsx`, `ConceptBlock.tsx`, `ConceptList.tsx` (passes on the `visible` it has), `useTermBox.ts`, `lib/copy/strategy.ts`, `test/helpers/searchHarness.tsx`. Test, modify: `ConceptList`, `StrategyCheckPane`, `SuggestTerms`, `RegisterPanelOrder`, `useStrategyCheck`, `components/protocol/__tests__/protocolSearchStates`; the e2e flow (:96).

**Interfaces.** Consumes `ViewMenu`. Produces:

```ts
interface TermMenuProps { term: Term; visible: boolean; disabled: boolean; meshPending: boolean; triggerRef: RefObject<HTMLButtonElement | null>;
  onChange: (next: Term) => void; onSynonyms: (heading: string) => void; onRemove: () => void }
// TermBox gains
synonymsOf(heading: string): void;
// searchHarness.tsx
export const termAction = (term: string, item: string): Promise<void>; // opens "Options for <term>", presses the item
```

**Rules.**
- Trigger: `IconButton` (`MoreHorizontal`, `icon-xs`, `data-term-menu`), "Options for {{term}}". The menu is a `ViewMenu` with `visible`, content `wrap-anywhere`, each item `[@media(pointer:coarse)]:min-h-11`. Items: radio group **Exact phrase** / **Nearby words** when `canBeNearby`; checkbox item **With narrower headings** and item **Synonyms from MeSH** for a heading; **Remove** last, after a separator.
- The row shows text, how it is matched (for a heading "With narrower headings" or "Without narrower headings"), count, menu. A reviewer and a viewer read the same words; the viewer has no menu and no count.
- Remove moves the focus as today: menu of the next row, else the previous, else the box. A change that merges two rows moves it to the row that stays. `onCloseAutoFocus` must not bring it back to a trigger that goes.
- `synonymsOf` leaves the text of the box alone; it says `synonymsFound`, or `synonymsNone` when nothing is left to add; an error is said as any lookup's, `invalid: false`. The focus stays on the trigger. **Dismiss** of that list goes to the box.
- The lines "Not in PubMed's phrase index" with **Match nearby words** and **Remove** stay in the row; after the first, the focus goes to the menu button.
- `MatchAs`, the narrower `Checkbox`, the ✕ and the key `matchAs` are deleted. `removeTerm` stays (limits, articles, sources).

- [ ] **Step 1: Failing tests** in `TermMenu.test.tsx`: "a phrase is switched to nearby words and back"; "a word, a wildcard and a heading offer no nearby words" (`it.each`); "narrower headings go off and on" (saved `narrower: false`, row says "Without narrower headings"); "synonyms of a heading already there" (1 request to `/mesh/heading`, list under the box, half-typed text kept, trigger focused); "no other name to add is said"; "MeSH down is said and changes nothing"; "Remove moves the focus to the next term, then to the box"; "the menu works by keyboard and gives the focus back" (Enter, Down, Escape); "the menu does not stand over another view" (open, browser Back → no `menu` in the page); "in a conflict the menu is off"; "the items are 44 px high on touch" (the class on every `menuitem`, `menuitemradio` and `menuitemcheckbox`).
- [ ] **Step 2: Existing tests that change.** Every press of "Remove <term>" becomes `termAction(term, 'Remove')`, every look for it the menu button: `ConceptList` ("a heading is added with its narrower headings, and can be used without them", "removing a term moves the focus to the next one" moves to the new file, "a phrase already added is switched…" and "the row of one word…" are replaced by the new ones), `StrategyCheckPane` "a phrase outside the index is labelled…" (focus on "Options for old heart"), `SuggestTerms` `inConcept` and "removing the term later records nothing…", "after a changed strategy…", "a conflict answered with Use theirs…", `useStrategyCheck` `removeTerm`, `RegisterPanelOrder` both tests, `protocolSearchStates` :75 (a viewer has no "Options for asthma"; "Remove asthma" would pass for nothing), the e2e :96 (the menu button). `StrategyCheckPane` "Remove takes the phrase out" stays: it is the button of the line.
- [ ] **Step 3: Run red.** Expected: no button "Options for …".
- [ ] **Step 4: Implement. Run green.** `grep -rn "MatchAs" frontend` finds nothing.
- [ ] **Step 5: Gates. Commit** `feat(search): a term has one menu`.

---

### Task 3: One concept open at a time
**Files:** Create `components/search/strategy/ConceptHeader.tsx`, `lib/search/suggestionState.ts` + `.test.ts`, `test/components/ConceptAccordion.test.tsx`. Modify `ConceptBlock.tsx`, `ConceptList.tsx`, `StrategyView.tsx`, `SuggestTerms.tsx`, `lib/runs/paneScroll.ts` + `.test.ts`, `lib/copy/strategy.ts`, `test/helpers/searchHarness.tsx`. Test, modify: `ConceptList`, `SuggestTerms`, `StrategyView`, `StrategyNotSaved`.

**Interfaces.** Consumes `TermBox` (Task 1). Produces:

```ts
// suggestionState.ts: the one place that says which candidates still wait; SuggestTerms uses it too
export function waitingCandidates(suggestions: Suggestions, concept: Concept): SuggestionRun['candidates'];
export type SuggestionState = 'working' | 'problem' | 'nothing' | number | null; // number: 1 or more wait
export function suggestionState(suggestions: Suggestions, concept: Concept): SuggestionState;
// ConceptHeader.tsx
interface ConceptHeaderProps { number: number; name: string; terms: number; open: boolean; panelId: string;
  notes: string[]; onToggle: () => void; figure?: ReactNode } // `figure` lands in Task 4
// StrategyView → ConceptList
openId: string | null; onOpen: (id: string | null) => void;
// searchHarness.tsx
export const conceptHeader = (name: string): HTMLElement; // the button with aria-expanded in the group of that name
export const openConcept = (name: string): Promise<void>;
export const conceptStatus = (name: string): HTMLElement; // the line the header's aria-describedby names
// paneScroll.ts: `nearest` moves the pane only when `el` is not whole inside it, and then as little as needed
export function scrollIntoPane(el: HTMLElement, block?: 'start' | 'center' | 'nearest'): void;
```

**Rules.**
- `StrategyView` holds `chosen: string | null | undefined`: `undefined` = nobody chose, `null` = closed by the person. `openId` = `null` when `chosen` is null; `chosen` when the document has it; else the id of the first concept. It is never derived from an index.
- `role="group"` named by the concept wraps header and panel, so a closed concept is still found by name. Name box, Remove concept, terms, box, suggestions are in the panel. The viewer's `h3` goes: the header is the heading for all.
- `notes` is made in `ConceptBlock`, in the order of "How it behaves", and is empty while open.
- `suggestionState`: `problem` when `lostSight`, a refusal of this concept, a failed run or `unrecorded`; else `working`; else the number waiting; else `nothing` when the run is `nothing`; else null. Not available, or a viewer → null.
- Adding opens the new one and focuses its name. Removing focuses the header of the next concept, else the previous, else Add a concept, and that concept opens. **Undo** opens the one that comes back and moves no focus. `[data-concept-name]` becomes `[data-concept-header]`.
- **In sight.** A press on a header, adding, **Undo** and a removal write the id that opens into a ref. A layout effect on `openId` in `ConceptList` takes it, clears it, and calls `scrollIntoPane(header, 'nearest')`: after the longer panel is gone from the layout, before the screen is drawn, so nothing jumps. Not `Element.scrollIntoView`, which moves every ancestor; and a header that takes the focus takes it with `preventScroll`. Arrival, another version and coming back write nothing there.
- Between concepts "AND" stays. The chip is read as "Concept 2" (`numberedConcept`, `sr-only`) and drawn as "2".

- [ ] **Step 1: Failing tests.**
  - `suggestionState.test.ts`: one row per value, plus: a decided candidate and one the concept already has do not wait; `problem` wins over a number; another concept's refusal → not a problem.
  - `paneScroll.test.ts`: "nearest leaves an element in sight where it is, and brings one above or below just inside" (three rows).
  - `ConceptAccordion.test.tsx`:
    - "the first is open on arrival, and opening one closes the other"; "pressing the open one closes it"; "the header has number, name, terms" (accessible name holds "Concept 2", the name, "1 term"; "3 terms").
    - "what is half typed survives closing and is said in the header": type `hea` in c1, open c2 → c1 says "Term not added"; reopen → box holds `hea`, line empty.
    - `it.each` "closed, it says: %s": Name not saved (over 200 characters); Term not added (a refused quote, whose alert is there on reopening); Looking up in MeSH (held); Choose a MeSH heading; Add a term needs a look; Names from MeSH; Suggesting; 1 suggestion; 2 suggestions; No other term suggested; Suggestions need a look (failed run; unread; choice not recorded).
    - "two things at once are both said": "Term not added · 2 suggestions".
    - "a suggestion that arrives in a closed concept is said there": start in c1, open c2, the poll answers → `conceptStatus` of c1 is the same node as before and says "2 suggestions"; focus and open concept unchanged; opened, the list is there.
    - "a heading picked before closing goes in, and the focus stays where the person is".
    - "a closed box still asks before leaving" (text in c1, c2 open, Go to PRISMA → `alertdialog`; emptied → none).
    - "the open concept is kept by its id when another version reorders and renames" (Use the other version: [c2 renamed, c1] → c2 open); "an open concept that a colleague removed leaves the first open".
    - "a new concept opens with the focus in its name"; "Use X opens it"; "removing the open concept opens its neighbour, whose header has the focus"; "Undo opens the one that comes back".
    - "the header that was pressed is kept in sight": `it.each` press, Use X, Undo, removal; spy on `Element.prototype.scrollIntoView`, which `scrollIntoPane` uses in jsdom, where nothing overflows: one call, on the header of the concept now open, with `{block: 'nearest'}` and no `behavior`. On arrival and after Use the other version: no call.
    - "Search, document and back keep the open one; a new visit opens the first".
    - "Tab goes from header to header past a closed concept"; "a viewer opens and reads every concept, and nothing is asked".
- [ ] **Step 2: Existing tests that change.** Only the first concept is reachable by role now, so a test that acts in another opens it first with `openConcept`: `ConceptList` "the suggested concepts are blocks…", "an empty protocol lets the person name the concepts", "removing…" focus and the four concept tests ("a removed concept with terms comes back to its place…", "a concept without terms goes with no message", "at 10 concepts…", "at 100 terms…"; names are read in the headers); `SuggestTerms` the four over `twoConcepts()` (`findButton('Outcome')` after `openConcept('Outcome')`; "each says that it could not be read" looks at one, opens the other; replace lines, do not add any net); `StrategyView`, `StrategyNotSaved` "Concept name" stay (first concept); `RegisterPanelOrder` stays (one concept). `ConceptList` "a viewer sees names and terms with no control": the only buttons are the headers. **Status in a concept group:** the header line makes two. Every existing test that reads one: `ConceptList` "a status line says that a lookup runs and what it found" (through `boxStatus`, Task 1), `SuggestTerms` "waiting is told, and the button waits" and "nothing to suggest" (by text, then `closest`): all three pass unchanged here. `grep -rnE "getByRole\('status'" frontend/test/components/{ConceptList,SuggestTerms,TermMenu,AddTermBox,ConceptAccordion}.test.tsx` finds only calls inside a named container.
- [ ] **Step 3: Run red.** Expected: no button with `aria-expanded` in the group; module `suggestionState` not found.
- [ ] **Step 4: Implement. Run green: the whole suite**, `npm run test:run`.
- [ ] **Step 5: Gates. Commit** `feat(search): one concept is open at a time, and a closed one says what waits in it`.

---

### Task 4: What each concept brings
**Files:** Create `hooks/search/useConceptCounts.ts`, `test/components/ConceptCounts.test.tsx`. Modify `services/strategyService.ts`, `lib/query-keys/screening.ts`, `ConceptHeader.tsx`, `ConceptBlock.tsx`, `ConceptList.tsx`, `StrategyView.tsx`, `lib/copy/strategy.ts`, `test/helpers/searchHarness.tsx`.

**Interfaces.** Produces:

```ts
// strategyService.ts
export type ConceptCounts = components['schemas']['ConceptCounts'];
export function countConcept(projectId: string, strategyVersion: number, conceptId: string): Promise<ErrorResult<ConceptCounts>>;
  // POST …/search-strategy/concept-counts {strategy_version, concept_id}
// screeningKeys, beside pubmedCheck and outside `project` for the same reason
conceptCounts: (projectId: string, strategyVersion: number, conceptId: string) => [...screeningKeys.all, 'concept-counts', projectId, strategyVersion, conceptId] as const;
// useConceptCounts.ts
export interface ConceptFigure { count: number | null; without: number | null; earlier: boolean }
export interface ConceptFigures {
  figureOf(conceptId: string): ConceptFigure | 'counting' | undefined;
  canCountAgain: boolean; countAgain(): void;
  quotaSpent: boolean;                                  // the last request was a 429
}
export function useConceptCounts(projectId: string, asked: {
  saved: StrategyRead | null; conceptIds: string[];   // those with a term, in document order
  asking: 'now' | 'soon' | 'never'; visible: boolean; onChanged: () => void;
}): ConceptFigures;
// searchHarness: servePubmed() gains
concepts: {strategy_version: number; concept_id: string}[]; conceptCount: (id: string) => ConceptCounts | Response; // and hold('concepts')
// Default {count: 500, without: 300}: not null, so no "Not counted" beside the terms', and not 812, the total of
// checkRead(). Always a `without`: that it shows from three concepts only is the page's own rule.
```

**Rules.**
- `asking` is the value `StrategyView` already works out for `useTermCounts` ('now' only when saved and the total is settled). Nothing starts while `!visible`, for a viewer, a text strategy or an unsaved one; a call on its way when the view hides ends and is kept.
- One request at a time, in document order, through `queryClient.fetchQuery` with that key, `staleTime: Infinity`, no retry: coming back to the page asks nothing twice. The loop follows `useTermCounts`.
- Answers are held with the query text they are about, in memory. Current = `sameQuery` with the present `saved.query_text`, so a rename, a note or a peer review asks nothing again. An answer whose text is no longer the saved one when it arrives is dropped. The last current one, once the query changes, is `earlier`.
- **Incomplete** = `count` is null, or `without` is null while three or more concepts of the saved document have a term. `fetchQuery` would keep that 200 for good, so the hook calls `queryClient.removeQueries({queryKey, exact: true})` for it at once. The figure it does have is shown.
- After an error or an incomplete answer the loop stops: the concepts not reached read "Not counted". **Count again** (`canCountAgain`) takes those and the incomplete ones, which read "Counting..." until answered; complete answers are not asked again.
- **Quota.** `quotaSpent` is true after a 429 (by status: a route's limit answers without a code) until the next request starts or the query changes. `ConceptList` then shows `countsQuota` once, in an always-mounted `role="status"` line under the list of concepts; not while the pane says a 429 of the total itself. No toast. It changes nothing in `useStrategyCheck` or `useTermCounts`.
- A 409 (`isStrategyChanged`) calls `onChanged` (= `draft.reload`) and waits for another version. `isRouteMissing` → `figureOf` is `undefined` for all, `canCountAgain` false.
- `StrategyView` gives the pane one `counts` whose `canCountAgain` is either's and whose `countAgain` calls both; the pane does not change.
- **Header:** "12,345 records" with `alone` read out; "Counting..."; "Not counted"; earlier → `opacity-60` and "12,345 records · earlier". A concept without terms shows none.
- **Open panel,** after Suggest terms: `Without this concept: 5,000 records`, only while three or more concepts of the document have a term and this one is one of them; null → `withoutNotCounted`; the same dimming and "earlier".

- [ ] **Step 1: Failing tests** in `ConceptCounts.test.tsx`:
  - "the header says the records alone"; "1 record" in the singular; "zero is a figure, null is Not counted".
  - "Without this concept shows from three concepts with a term" (`it.each`: two; three; three of which one is empty → not shown).
  - "nothing is asked before the save and the total" (total held → 0; answered → requests); "one request at a time, none after a refusal" (429 on the first → 1 request, the rest "Not counted"; Count again → asked).
  - "a missing figure is asked again: %s" (`it.each` `count`; `without`): three concepts, 200 with that figure null for the first → "Not counted" in its header, or "Without this concept: not counted" beside its count in the header; **Count again** there; pressed → a second request for that concept, the figure shows, the button goes. With `renderHook` under `new QueryClient({defaultOptions: queryDefaultOptions})`: the harness's client has `gcTime: 0` and forgets the null by itself, so there the test would pass without the rule.
  - "two concepts and no without is a whole answer" (`without: null` → no Count again).
  - "a spent quota is said once, and stops nothing else" (three concepts; 429) → one `countsQuota` on screen, no toast; an edit saved → the total and the new term are asked, and the concepts again; with a term not counted too, one press of Count again asks the terms and the concepts, and the sentence goes.
  - "a late answer of an earlier query never shows" (held for version 1, edit saved as 2, released → its number is nowhere); "after an edit the figure is dimmed and says earlier, until the new one".
  - "a rename or a review asks nothing again" (rename saved as version 2 → no new request, not dimmed).
  - "hidden, nothing is asked, and coming back asks once" (saved while the document is on screen).
  - "a strategy changed meanwhile is read again" (409 → 1 more GET, then version 2 is asked).
  - "a viewer is asked nothing and reads no figure"; "a server without the route shows no figure and no Count again"; "a query is in no key" (`JSON.stringify` of all query keys under `concept-counts` holds no term).
- [ ] **Step 2: Run red.** Expected: no text "812 records" in the header; 0 requests to `concept-counts`.
- [ ] **Step 3: Implement. Run green** with `StrategyCheckPane`, `ConceptAccordion`, `SuggestTerms`. `StrategyCheckPane` "Count again waits until a count can start" and "a counts call that fails marks its terms" must pass unchanged, and "a first term whose save failed…" too: a figure is "Counting..." only while `asking` is not `never`.
- [ ] **Step 4: Gates. Commit** `feat(search): each concept says what it finds alone and what the query finds without it`.

---

### Task 5: Peer review and Copy for review
**Files:** Create `components/search/strategy/PeerReview.tsx`, `lib/search/reviewText.ts` + `.test.ts`, `test/components/PeerReview.test.tsx`. Modify `lib/search/strategyDocument.ts` + `test/strategyDocument.test.ts`, `StrategyView.tsx`, `lib/copy/strategy.ts`, `test/helpers/searchHarness.tsx` (`strategyRead` already gives `protocol_fields`; an option leaves the key out; the PUT stores name and note of a review stripped, as the server does). Test, modify: `StrategyNotSaved` "over two equal queries says where the difference is" (the new sentence).

**Interfaces.** Consumes `sameQuery`, `useCopyToClipboard`, `useUnfinished`, `formatCalendarDate`, `localToday` (`lib/search/sources.ts`). Produces:

```ts
// strategyDocument.ts
type PeerReview = components['schemas']['PeerReview'];
/** With a review the document is version 2; without one it is version 1 and has no key for it. */
export function withPeerReview<D extends StrategyDocument>(document: D, review: PeerReview | null): D;
// documentToSave: `peer_review` as the server stores it, and no key for it when there is none
// reviewText.ts
/** What a colleague needs to read the query: plain text. */
export function reviewText(document: StrategyDocument, queryText: string): string;
// PeerReview.tsx
interface PeerReviewProps { document: StrategyDocument; saved: StrategyRead | null; unsaved: boolean; canReview: boolean; locked: boolean;
  onEdit: StrategyDraft['edit']; onUnfinished: OnUnfinished }
```

**Rules.**
- **What is sent is what the server stores.** `documentToSave` gives `peer_review` with `name` trimmed and `note` trimmed, blank or missing → `null`; the other two fields as they are (`QueryText` is not stripped). Without a review the key is left out, also when it is there as null. Else the document sent and the one stored differ for ever, and `drain` sends PUT after PUT.
- **The same for the other texts of that function.** They are all trimmed, but by `String.trim`, which leaves U+0085 (next line) where the server's strip takes it: a pasted note ending in it (`reused[].note`, `limits_note`, a review's note) loops too. One helper there, `strip`, takes `\s` and U+0085 off both ends, and replaces every `.trim()` of `documentToSave` and `reasoned`. `collapse` stays: control characters never reach a term.
- A section after Reused sources, for both kinds of strategy, never remounted by `revision`. `h2` = `review`; without a review `reviewHelp`; with one `reviewedBy`, the note with its line breaks, and "Reviewed on an earlier query" when `sameQuery(review.query_text, saved.query_text)` is false. While an edit is not saved the last comparison stands.
- The form is in the page's flow, not a dialog: name (`oneLine`), `Input type="date"` (starts at `localToday()`, which is also its `max`; the form is `noValidate`, so our own sentence is said), note (`Textarea`, `maxLength` 1000, NUL removed). Name trimmed 1 to 200 code points, date whole and not after `localToday()` as it is at the press. A problem is linked to its field. Submit goes to `onEdit(withPeerReview(…))` and gives the focus back to the button that opened it; Cancel empties it.
- `query_text` = `saved.query_text`. So Save of the form is `aria-disabled` with its reason while the strategy is unsaved ("Save your changes first.") or has no query ("Add a term first."); writing in it is always possible. **Edit** keeps the stored `query_text`, waits for no save of the strategy, and is off only during a conflict. **Record a new review** shows when the query is an earlier one. **Remove the review** removes at once; the button that stays takes the focus.
- **What the form opened on.** Opening keeps `{saved, review}`: the saved row, and the document's review (or null). On Save, before anything else is written:
  - the document's review is not that one (name, date, note and `query_text`, compared as `documentToSave` gives them, so the person's own save is no news) → `reviewChanged`, or `reviewGone` when there is none now;
  - else, for a new review, `saved.query_text` is not `sameQuery` with the one opened on → `reviewQueryChanged`.

  Then nothing goes to `onEdit`: the boxes keep their text, the sentence is a `role="alert"` in the form, the stored review stands above the form as always and so shows the newer one, and `{saved, review}` becomes the present pair. The next Save takes the present one: Edit keeps the `query_text` of the review now stored; a new review, or an Edit whose review is gone, takes the present `saved.query_text` and waits for a saved strategy like any new one.
- Submit writes over the present document without `from`: a colleague's rename or limit loaded meanwhile is in that document, is kept, and does not stop the save.
- The form counts in `onUnfinished` while it is open and differs from what it opened with. It stops neither the save nor a run.
- No form, Edit or Remove for a viewer, nor when `saved` has no key `protocol_fields` (Mixed versions). With no saved strategy yet the button waits, "Save your changes first.".
- **Copy for review**, for every role: `useCopyToClipboard`; the button stays, and a `role="status"` beside it says "Copied"; a refusal is the hook's own toast. It sends no request. Off, with the same two reasons, while unsaved or empty.
- `reviewText`, blocks separated by a blank line: `PubMed query` and the query; `Concepts`, one line each, `1. Population: asthma; heart attack (nearby words); Asthma (MeSH, with narrower headings)`; `Limits`, each with its value and reason; `Reused strategies and filters`, note and reference. An empty block is left out; a text strategy has the query, its limits note and sources. Titles and words come from the copy module (add the few keys it lacks here).

- [ ] **Step 1: Failing tests.**
  - `strategyDocument.test.ts`: "without a review the document is version 1 and has no key" (`'peer_review' in` → false, from a version 2 document too); "with one it is version 2"; "a text strategy too". For `documentToSave`: "writes a review as the server stores it" (outer spaces and line breaks of name and note go, inner ones stay, a blank note → null, a missing one → null); "without a review there is no key" (`peer_review` null, undefined, absent); "strips what the server strips" (`it.each` reused note, limits note, review note, each ending in `\u0085`).
  - `reviewText.test.ts`: exact text for a full strategy, for an empty one of each block, for a text strategy; a `$&` in a term comes out as it is.
  - `PeerReview.test.tsx`: "a review is saved with the query it is about" (1 PUT: `version: 2`, the four fields); "removing it saves version 1 without the key"; "Reviewed on an earlier query" (edit a term → said once saved; Record a new review → gone); "editing the name keeps the query it was about"; "a note ending in a new line is sent trimmed, in one PUT" (then a wait longer than the save delay: still 1); "a review a colleague saved while the form was open is not replaced unseen" (`it.each` Edit, Record a review, Record a new review: form open, server at version 2 with the colleague's review, read again, Save → 0 PUTs, the colleague's name on screen, the sentence, own text still in the boxes; Save again → 1 PUT, and after Edit its `query_text` is the colleague's); "a review removed meanwhile is said, and Save again records it for the present query"; "a query that changed while the form was open is not recorded as the one reviewed" (0 PUTs and the sentence; Save again → the new `query_text`); "another change meanwhile does not stop the save" (a colleague's limit note → 1 PUT that holds it); "without a name, or with a date after today, it says why and saves nothing"; "it waits for the save, and says so"; "a review half written asks before leaving" (then Cancel → no question); "a review half written stops neither the save nor the run"; "the form stays when the other version is taken"; "Copy for review copies plain text and says so" (clipboard text = `reviewText`, 0 requests, `status` "Copied"); "a refused clipboard says so and never Copied"; "a viewer reads and copies, and has no form"; "a server before peer review offers no form, and copies"; "the sections stand in the order of the spec" (Add a concept, More limits, Reused strategy or published filter, Peer review); "nothing written is in the URL or in a browser store".
- [ ] **Step 2: Run red.** Expected: `withPeerReview is not a function`; no heading "Peer review".
- [ ] **Step 3: Implement. Run green** with `ReusedSources`, `StrategyNotSaved`, `useStrategyDraft` and `protocolState` (it keeps the review over Use the protocol's strategy).
- [ ] **Step 4: Gates. Commit** `feat(search): a peer review is kept with the strategy`.

---

### Task 6: The narrow layout
**Files:** Create `components/search/strategy/TotalBar.tsx`, `test/components/StrategyNarrow.test.tsx`. Modify `components/protocol/search/ProtocolSearchView.tsx`, `StrategyView.tsx`, `StrategyColumns.tsx`, `StrategyCheckPane.tsx` (classes and `paneRef` only), `components/search/PubmedCredit.tsx`, `components/ui/sonner.tsx`, `lib/copy/strategy.ts`. Test, modify: `StrategyCheckPane`, `StrategyView` ("a long text without spaces wraps inside the view" looks for `wrap-anywhere` without the container class), `components/protocol/__tests__/protocolSearchView`.

**Interfaces.** Produces:

```ts
// StrategyView
barSlot: HTMLElement | null; // drawn there through a portal; ProtocolSearchView keeps the node in state
// StrategyCheckPane
paneRef: RefObject<HTMLElement | null>;
// TotalBar.tsx
interface TotalBarProps { check: StrategyCheck; outdated: boolean; onSee: () => void }
```

**Rules.**
- `ProtocolSearchView`: outer `div hidden={!visible}` = `@container/strategy flex min-h-0 flex-1 flex-col`; in it the scroll pane (its classes and `ref={container}` stay, without `hidden`) with all it holds today, then the slot. `@container/strategy` leaves the root of `StrategyView`: columns and bar then ask one box and turn at one width. The breakpoint is `@[56rem]/strategy` everywhere; `56.25rem` is gone from `frontend/`.
- `StrategyColumns` becomes classes only: column, then pane, at every width. The `ResizeObserver`, `flushSync`, `narrow`, `TWO_COLUMNS_PX`, `data-strategy-columns` and the pane's `order-first`/`order-none` are deleted.
- The bar: `@[56rem]/strategy:hidden`, one hairline on top, `bg-background`, `pb-[max(0.5rem,env(safe-area-inset-bottom))]`. Shown with a strategy document and for reviewers and managers only. It says the count of `check.result` with `recordsOne` / `recordsMany`; dimmed with "earlier" when `outdated` or after a failure; `search.checking` while the first is asked; `checkFailureMessage(check.failed)`, the pane's own sentence, when it failed with none before (a spent quota is not "PubMed did not answer"); `noTotal` else. `StrategyView` works out `outdated` as the pane does. It is no live region: the pane says the same already.
- `paneRef` replaces the pane's own `pane` ref, which `askAgain` uses.
- **See them** calls `scrollIntoPane(pane, 'start')` and focuses the pane with `focusableUntilBlur` and `preventScroll`.
- **Messages.** They are drawn at the bottom of the window, over the bar, and the one with **Undo** stays ten seconds. `TotalBar` keeps `--total-bar` on `document.documentElement`: how far its top is from the bottom of the window, by a `ResizeObserver`; it is removed when the bar has no height (wide view, hidden view) and on unmount. `Sonner` gets `offset={{bottom: 'calc(24px + var(--total-bar, 0px))'}}` and `mobileOffset={{bottom: 'calc(16px + var(--total-bar, 0px))'}}`: 24 and 16 are its own defaults, so without the bar nothing moves. Both, because the bar also shows on windows above Sonner's 600 px.
- **The link of the PubMed notice** (`PubmedCredit`, always in the pane of a reviewer) is one text line high, and the phone case measures links too. It gets `relative inline-block max-w-full` and `COARSE_HIT`; words, colour and underline stay. The paste panel in Sources draws the same component and gets the same hit area.

- [ ] **Step 1: Failing tests** in `StrategyNarrow.test.tsx`: "the results follow the concepts at every width" (`compareDocumentPosition`; no `order-` class); "the bar stands outside what scrolls" (no ancestor with `overflow-y-auto`, and after the scroll pane); `it.each` "the bar: %s": a total; an unsaved edit → dimmed, earlier; checking; failed with nothing before (502, and 429 with its own sentence); no term → No total yet; and, rendering `TotalBar` with a `check` that has `result` and `failed`, failed with a last result → dimmed, earlier; "See them focuses the results"; "a viewer and the start screen have no bar"; "hidden, the bar is not in the page's tree" (by role); "messages stand above the bar while it shows" (an observer stub that reports a height, `getBoundingClientRect` stubbed: `--total-bar` is set; no height, and unmounted → gone); "the link of the PubMed notice has the touch hit area" (it holds `relative`, `inline-block` and every class of `COARSE_HIT`).
- [ ] **Step 2: Existing tests.** `StrategyCheckPane` "in one column the pane comes first in the order of Tab, as it is drawn; in two, second" is deleted with its `ResizeObserver` stub: the first new test replaces it. "in two columns the pane is never taller than the view, and scrolls by itself": the prefix becomes `@[56rem]/strategy`, and so in `protocolSearchView` "the results pane is measured from the view" (:319). **The bar says the failure too**, so these read it inside the pane (`within(screen.getByRole('complementary'))`): "PubMed is down: it says so, and editing goes on" ("Not checked: PubMed did not answer") and "too many checks: try again in a minute". `KnownArticles` "Not checked…" reads an `alert`, which the bar is not, and stays. If `titles` is already in the tree, its two tests named under "The second to merge" change here as well.
- [ ] **Step 3: Run red.** Expected: no button "See them"; the link without `after:h-11`.
- [ ] **Step 4: Implement. Run green** with `protocolSearchView`, `protocolSearchStates`, `planPanel`, `StrategyCheckPane`, `PastePubmedPanel`. `grep -rnE "56\.25rem|TWO_COLUMNS_PX" frontend/components` finds nothing.
- [ ] **Step 5: Gates. Commit** `feat(search): on a narrow screen the results follow the concepts and the total stays`.

---

### Task 7: End to end, docs, and the browser
**Files:** Modify `frontend/e2e/flows/search-planning.ui.e2e.ts`, `frontend/e2e/_fixtures/pubmed-route.ts`, `docs/reference/current-strategy.md`.

- [ ] **Step 1: Fixture.** `pubmedRoute` answers `**/search-strategy/concept-counts` with `{count, without}` (option `concept?: (id: string) => {count: number | null; without: number | null}`, default `{count: 500, without: 300}`) and returns the requests as `concepts`. The route leaves the list `OUTSIDE`, which fails a test on it today; the other routes there still do.
- [ ] **Step 2: Flow.** The case "build, save to protocol, and the start box is still offered" grows: three concepts with a term each → "Without this concept: …" → record a review → "Saved" → reload → the review is there, the first concept is open. The viewer case also asserts 0 requests to `concept-counts`, no box, and that every concept opens. One new case, **"by keyboard alone, and on a phone"**: Tab to a header, Enter opens it; type, Down, Enter adds nearby words; type `half`, open the next concept, "Term not added"; Go to PRISMA asks, Keep editing; menu of a term by keyboard, Remove, the focus is on the next. Then the phone, in a `touchPage(browser, 390, 844)`, with concept 1 holding enough terms to pass one screen:
  - the bar is inside the window; **See them** puts the results in it and focused; scrolled to concept 2, a press on its header leaves that header whole inside the scroll pane; the same after Undo below;
  - remove a concept with terms: the box of the message and the box of the bar do not overlap, and both are inside the window; **Undo** works;
  - `expectFitsPhone` (`_fixtures/phone.ts`) for the Search view and the bar: no sideways scroll, and every button and every link (the helper measures `a[href]` too, so the one of the PubMed notice, Task 6) 44 px by its hit area, the `::after` box included, never by `boundingBox()`; its `views` is the number of scrollers it finds on this view. The text boxes of this slice are measured by their own box, 44 px high.

   Each case checks the console, and that no term, reviewer name or note is in `page.url()`, `localStorage` or `sessionStorage`. Axe: no violation, light and dark.
- [ ] **Step 3: Run.** `npm run test:e2e:local -- flows/search-planning flows/shell-frame flows/protocol-board` (a bare `search-planning` also matches the path of a worktree of that name and selects every test). Expected: all pass. A failure of the app is fixed in the owning task's files with a unit test first.
- [ ] **Step 4: Docs.** `current-strategy.md`, "Document versions 1 and 2": add that the review is recorded in Search, keeps the query it was about, and that a client which finds no `protocol_fields` in a read must not send version 2. `bash scripts/docs/check-frontmatter.sh` → "Frontmatter check passed for all tracked docs."
- [ ] **Step 5: Browser check** with the `design-review` skill, a screenshot of each row.

  | Where | Look at |
  |---|---|
  | desktop 1440 | one open concept, headers in line (chip, name, terms, figure); pane sticks and its end can be reached; no bar; one filled button |
  | 1024, sidebar open and closed | which side of 56 rem the view is on; bar and columns turn at the same width, never both or neither |
  | 390, touch | results after the concepts, bar over the safe area and never over the last control, a message above the bar, the opened header in sight, 44 px hit areas and text boxes, ways to add wrap, menu and form fit, keyboard of the phone does not hide the box. With records of `titles` in the tree: done by the second to merge |
  | dark | dimmed figures and the closed line still readable |
  | keyboard | order plan line → concepts → limits → sources → review → results → bar; focus back after menu, removal, form |
  | reader (VoiceOver) | header read as "Concept 2, name, terms, records alone", expanded or not; an arriving suggestion spoken once; "Copied" spoken |
  | viewer role | every concept opens; no box, menu, figure, form or bar; Copy for review works |

- [ ] **Step 6: Gates**, `npm run test:run`, and **commit** `test(search): build a strategy concept by concept, end to end`. The PR text says: frontend only, safe in either order of deploy, what differed from "Checked against the code of `place`", and what the second to merge owes (the list under "Files shared").
