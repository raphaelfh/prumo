---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Search planning, slice `colour` Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1199.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One soft colour per concept links the concept, its words in the titles and its part of the query; the rows of Sources show their state with icon, words and a tint.

**Architecture:** Four soft tokens per theme. `StrategyView` holds the only map from concept id to hue, in memory, filled by a pure function and restarted by the draft's `revision`. Three more pure functions find the words in a text, find each concept's part in the server's query, and give a source row its tone. Components only draw.

**Tech Stack:** React 19 + React Compiler, Tailwind v4 (`@theme inline`), Vitest + MSW, Playwright.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`: 4.5, section 1, the colour in 4.1 and 4.3, 4.6, section 5 row `colour`. Look: `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query/.superpowers/search-redesign/{src.html,synthesis.md}`.

## Check against the real code before Task 1

Read on 2026-12-27: `place` as built (`feat/search-planning-place`, `23b5c7bd`), and the plans of `workspace`, `titles` and `sources`, which are not built. **Look again** marks what only their code can settle. Where the code differs, the code wins for names and the spec for behaviour. Write each difference in the ledger, with the task it touches.

1. `ConceptHeader`: the plan of `workspace` produces these props, `{number, name, terms, open, panelId, notes, onToggle, figure?}`, the chip `bg-muted text-foreground`, "Concept 2" `sr-only`, the status line outside the button and `[data-concept-header]`. **Look again.**
2. An earlier figure says "· earlier" and is not dimmed; count and figure are `text-foreground` on the fill. Seen in the code of `workspace`.
3. `StrategyView` is above `key={revision}` of `ConceptList` and stays mounted while hidden. It hands the whole `draft` to `StrategyCheckPane`, and the pane draws `KnownArticles` (with `draft`) and, in the plan of `titles`, `PubmedRecords`, which gets the query text and no document.
4. `restoreConcept` puts back the same concept and id; rename keeps it; Start over makes new ids. Undo is offered only for a concept that had terms. Nothing on the page reorders concepts: only another version does. `revision` grows on Start over, `replace` and Use the other version, on no edit, and the Undo messages go with `ConceptList`. New beside it: `restarts`, which does not grow on Use the other version; not used here.
5. Plan of `titles`: the title is a text node inside a button over the whole row, the abstract is a `StructuredAbstract`, and the `ul` of an earlier query takes `EARLIER` (`lib/search/earlier.ts`), which mutes every text in it and uses no opacity. Seen in the code of `titles`.
6. As written: one `<p>` in the pane; `StructuredAbstract` takes only `{abstract}`, used by `ScreeningParts` and `title/RecordFrame`.
7. As in "The query" and Task 4. `render_concepts` is new there: the concepts joined by ` AND `, that is `core`.
8. `statusText(read, document)` gives one string, drawn in a `span` of the `li`, in no live region. It takes the names from `draft.document`, not from the saved one.
9. Plan of `sources`: `SourceGroup.state` as named here; `SourceRow` draws the planned words, "Not searched" and the line of `earlierUnfinished`; `SearchListRow` draws the text and notes of each run from `rowStatus(row)`, which returns `{text, notes}` today. It says "icon and words" and names no icon. **Look again**, `PubmedPlan.tsx` too.
10. `conceptHeader` and `openConcept` come with `workspace`; `servePubmed().records` and `recordsRead` with `titles`. Both e2e fixtures exist. The case names used in Task 6 are those the plans of `sources`, `workspace` and `titles` leave.
11. `index.css` did not change in `place`. The table of Task 1 was computed again: the same values.
12. Two texts become false, both of Task 1: the comment above the PICO tokens in `index.css` and rule 11 of `frontend-ux`. **Look again** after the three slices: `git grep -n -i "no colour\|slice .colour\|pico" -- frontend .agents docs/reference docs/superpowers/design-system`.

## Global Constraints

- **Rulings after `place` was built (they win over the text below).** 
  - `KnownArticles` takes the signs of the draft, as its names do today; the records, the key and the query take those of the saved document.
  - 0 imported with no reported count and no reason is `plain`, not `done`; one more row in the `it.each` of `rowStatus.test.ts`.
  - Task 5 replaces every icon and text colour `sources` drew for a state; it adds no second icon.
  - End-to-end runs on this machine use the installed browser through `pw.local.config.ts`, `e2e-env.sh` and `e2e-up.sh` of the rollout ledger (`.superpowers/ledgers/2026-12-26-search-planning-rollout/e2e/`), copied into the slice's workspace; never a download.
- **Start gate:** `titles`, `workspace` and `sources` are merged. In a new worktree cut from `origin/dev`: `test -f frontend/components/search/strategy/PubmedRecords.tsx && test -f frontend/components/search/strategy/ConceptHeader.tsx && test -f frontend/lib/search/sourceGroups.ts || echo STOP`. Copy this plan and the spec from the `search-query` worktree if `dev` does not have them. Work only in this worktree; `npm ci --prefer-offline`.
- Frontend only. No migration, no route, no API type. The local database is shared: never `make db-fresh`, `make reset-db` or a migration. Never bare `git stash`. Never print `backend/.env`. One PR to `dev`.
- **Colour is never the only sign:** the position number or the words stand beside it; in a title or an abstract the number stands at the first mark of each concept, and every mark is underlined. No colour says that a result is good or bad.
- **Only Search and Sources change.** `ElementLabel`, the protocol document, the board and Screening keep their look and their tests unedited.
- Hues are never stored: not in the document, a query, a URL, `localStorage` or `sessionStorage`.
- No `RegExp` built from a person's text. Titles, abstracts, names and queries are text nodes, never HTML.
- Whole class names in source, so that Tailwind finds them. No hex, no inline colour. Text through `t(ns, key)`. React Compiler rules (`frontend/AGENTS.md`). No file above 800 lines.
- No test calls PubMed or a model. Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and never name a model.
- **Gates**, end of **every** task, all exit 0 with no `FAIL` and no exception: an export lands in the task of its first production use, so `knip --production` finds nothing (never `scripts/fitness/run_all.sh` by hand):

```bash
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

## Review Focus

| # | What goes wrong | Pinned in |
|---|---|---|
| 1 | A hue moves after a removal, Undo, a reorder or a colleague's change; a PICO concept used again comes back grey | Task 2, `conceptHues.test.ts` and `conceptColour.test.tsx` |
| 2 | The query shown or copied differs from the server's text by one character | Task 4, `queryParts.test.ts` |
| 3 | A mark splits an accent or a surrogate pair, changes a title, or runs long on a hostile term | Task 3, `conceptWords.test.ts` |
| 4 | A reader hears numbers inside every title | `tokens.contrast.test.ts`, "the number of a concept is drawn with an empty text for a reader" (jsdom loads no CSS) |
| 5 | Text or number under 4.5:1 on a fill, in one theme only or only in a list of an earlier query | Task 1, `tokens.contrast.test.ts`; Task 3, `PubmedRecords.words.test.tsx` |

## How it behaves, and what we decide

**Hues.** `population`, `index` (`index_models`), `comparator` (`comparator_models`), `outcomes`.
- First sight of a document: each PICO concept takes its own hue (the first concept, if two hold one element; the second is neutral). Then the others, in document order, take a free hue, trying `outcomes`, `comparator`, `index`, `population`: Population and Index are the elements a new strategy starts with, so they are taken last. No hue left → neutral.
- Later: a known id keeps what it has, neutral included. A new PICO concept takes its own hue unless a concept **in the present document** holds it. If only an absent one does (Population removed, then **Use Population**), it takes the hue and the absent id is forgotten: Undo then brings that one back as a new concept: a PICO one neutral, any other with a free hue or none. If a present custom concept holds it, the PICO concept is **neutral until the page is opened again** (spec, section 6); then it gets its own hue and the custom one takes another. Cost: one grey PICO concept for a while. The other choices are worse: moving the custom hue breaks "keep them", and lending another element's hue would lie.
- Against all others a removed concept keeps its hue reserved, so Undo finds it, also after the document was empty for a moment. Cost: after many removals a new custom concept can be neutral until the page is opened again.
- **The map restarts only on a signal**, the draft's `revision`, never because ids differ. When it grew (Start over, Use the protocol's strategy, Use the other version), ids that are not in the new document are forgotten; those that are keep their hue, so a colleague's version of the same strategy moves nothing. No Undo crosses it. Without the signal, an empty document or a text strategy leaves the map alone.
- Cost: a colleague's wholly new strategy that a read brings in, with nothing edited here, has no signal. Its PICO concepts get their own hues, its custom ones can be neutral until the page is opened again.

**Number.** The place in the document, concepts without terms counted, as the header draws it. It changes on reorder; the hue does not.

**Header.** The button is filled with the soft hue, the chip on it is `bg-background` with the number in the ink. All text on the fill is `text-foreground`: muted grey is 4.36:1 on Population in light. The status line, terms, menus and the AI panel stay neutral. Hover: the fill at 70%.

**Words.** Matched on the text shown, after lower case and removal of accents; a word is a run of letters, digits and marks. A hyphen or slash parts words, on both sides.
- Phrase, single word: its words in a row. Nearby: its words in a row, in any order. MeSH heading: its own words in a row, whatever `narrower` says; its synonyms and narrower headings are not known here.
- Between two words of a match only spaces, hyphens, slashes, commas, apostrophes or quotes may stand; a colon or semicolon ends it. So does a full stop, unless the term itself has one after that word: `E. coli`, `S. aureus` and `St. John's wort` mark the same text, and `heart failure` does not mark "heart. Failure". Any other sign follows the same rule: `CD4+ T cells` marks "CD4+ T cells" and not "CD4: T cells". Cost: the term `E coli` does not mark "E. coli".
- `*` stands for any letters or digits inside one word. Fewer than four characters of the term before its first `*` → no mark: the rule of `SHORT_WILDCARD` on the server.
- A match does not start or end inside a decimal number: `5 mg` marks nothing in "0.5 mg" or "0·5 mg".
- Each word belongs to the first concept that matches it. Nothing is marked twice.
- A title without a mark says nothing. No text says why PubMed returned a record: an opened record tells a reader, in one hidden line that is not copied, which concepts are marked in it. The MeSH line and labels of abstract sections are not marked.

**A mark** is a `mark` with `role="none"`, the soft fill and a 2px underline in the ink. **The first mark of each concept in one title, and in one abstract** (all its sections together), also has the concept's number after it, a small raised figure; later marks have none, so that the page stays calm. The figure is CSS content with an empty text alternative: not in the DOM text, not copied, not read. It is in the text colour, not the ink, because it stands on the fill in a list of an earlier query too, where all else is muted. A neutral concept has `bg-muted` and a grey underline, and its number in the same places. Above the records one line, the key, names the concepts that have terms: chip and name, and "Concept N" for a reader. The pane has no other key.

**The query.** `saved.query_text`, untouched, in slices. Each concept is printed as the server prints it only to look for it. The parts must stand joined by ` AND `, after 0, 1 or 2 opening brackets that the limits explain, and nothing may be left over that a limit does not explain. Else one plain text. Limits stay plain. A line above it says that it is the saved query only while the edits wait for something that lasts (`draft.held`: a save failed and none has worked since, a conflict, a text the server refuses); once a newer version was read, as in a conflict, the saved query is that one, and the line says instead that this is the query as last read; not during the ordinary second of autosave, where a line that comes and goes would move the page. Each part has its number, drawn as in a first mark; it refers to the headers and to the key above the records.

**States of Sources.** One pill: icon, words in `text-foreground`, `bg-<status>/10`; `failed` has `bg-destructive-text/10`, because the dark fill at 10% is 1.03:1 on the page and the text token is 1.11:1.

| Tone | When | Icon | Colour |
|---|---|---|---|
| `planned` | Planned, Planned · needs its own query | `CalendarClock` | info |
| `running` | waiting to import, importing; also with notes | `LoaderCircle`, still | info |
| `done` | all imported, no note | `Check` | success |
| `attention` | part imported, more than shown, or any note (refused, file open, not returned, not readable) on a run that is not `running`, `failed` or withdrawn | `TriangleAlert` | warning |
| `failed` | import stopped or stopped answering; also with notes | `CircleX` | destructive |
| `plain` | 0 results, not imported with its reason, not searched, withdrawn | `Minus` | `bg-muted` |

Green says that the import ended whole, never that the search was good: 0 results has no colour.

**New copy:** `strategy.conceptsKey` "Concepts" (accessible name of the key line, Task 3); `strategy.queryIsSaved` "This is the saved query, without your last changes."; `strategy.queryLastRead` "This is the query as you last read it. The strategy was changed elsewhere." (a newer version was read, as in a conflict); `strategy.conceptsMarked` "Concepts marked in this record: …" (hidden line of an opened record); `protocolSearch.reviewerNote` "You can edit the strategy. Only project managers can edit the protocol."

## Requirement map

| Spec | Where |
|---|---|
| 4.5 "Tokens … light and dark" | Task 1 |
| 4.5 "A PICO concept has its own hue"; 6, its exception | Task 2, "a PICO concept has its own hue even after a custom one", "a PICO concept removed and added again from the protocol has its own hue" (with and without Undo); "a PICO concept whose hue is taken…" |
| 4.5 "timing, setting and custom concepts take the free hues in document order" | Task 2, "the others take free hues in document order" |
| 4.5 "and keep them while the page is open" | Task 2, "removal, undo, reorder and rename keep hues", "remove the last, add, Undo", "a colleague's change keeps hues" |
| 4.5 "from the fifth on, neutral" | Task 2, "the fifth concept is neutral" |
| 4.5 "Always with the position number: concept header"; 4.1 the header | Task 2 |
| 4.5 "words in titles and abstracts (soft fill and underline on every mark"; "the number only at the first mark…" | Task 3, "the words of a concept are marked…"; "the number stands at the first mark only" |
| 4.5 "Show the query"; "missed by" | Task 4; Task 2 |
| 4.5 "Sources states: icon, words, 10% tint"; 4.3 the earlier run on the parent row | Task 5, also "an earlier unfinished run shows its line with the warning icon" |
| 4.5 "Text on a soft fill ≥ 4.5:1 in both themes, tested" | Task 1 |
| 4.5 "`frontend-ux` rule 11 is rewritten to allow it" | Task 1 |
| 1 "one soft colour per concept links the concept, its words in the titles and its part of the query" | Task 6, flow "one colour links a concept, its words and its query" |
| 1 anti-goal "colour as the only sign"; "a word that judges a result" | number tests of Tasks 2 to 4; Task 5, "0 results has no colour" |
| 1 non-goal "colour in Screening" | Task 3, "without the prop nothing changes"; Task 6, browser line |
| 4.3 other rows, states, order (order unchanged) | Task 5 |
| 5 must be proved: contrast test; fifth concept; removal keeps hues | Task 1; Task 2; Task 2 |
| 5 one E2E flow; docs in the same PR | Task 6 |

---

### Task 1: Tokens and the rule

**Files:** Modify `frontend/index.css`, `frontend/test/tokens.contrast.test.ts`, `.agents/skills/frontend-ux/SKILL.md` (`.claude/skills/frontend-ux` is a link to its folder). Test: `components/**/ElementLabel.test.tsx` stays unedited.

**Produces** the utilities `bg-pico-<x>-soft` that Tasks 2 to 4 use. No TypeScript module: `conceptHues.ts` comes in Task 2 with its first use, so that knip stays at zero.

**Tokens** (`:root` and `.dark`), each with its line `--color-pico-<x>-soft: hsl(var(--pico-<x>-soft));` in `@theme inline`:

| | Light | Dark |
|---|---|---|
| `--pico-population-soft` | `222 85% 93%` | `225 38% 24%` |
| `--pico-index-soft` | `175 48% 89%` | `175 48% 15%` |
| `--pico-comparator-soft` | `322 75% 95%` | `317 30% 21%` |
| `--pico-outcomes-soft` | `54 70% 85%` | `54 45% 15%` |

Ratios, computed on 2026-12-27 from `index.css` with the WCAG formula. "Selected" = page text under the 10% selection; "hover" = the fill at 70% over the page.

| | Text | Ink | Muted grey | Focus ring | Selected | Hover text | Ink on page (chip) |
|---|---|---|---|---|---|---|---|
| population, light | 16.07 | 5.96 | **4.36** | 14.30 | 13.18 | 17.16 | 7.38 |
| index, light | 16.67 | 5.03 | 4.52 | 14.84 | 13.66 | 17.59 | 6.00 |
| comparator, light | 17.12 | 5.84 | 4.65 | 15.24 | 14.02 | 17.92 | 6.79 |
| outcomes, light | 16.89 | 5.31 | 4.58 | 15.04 | 13.84 | 17.75 | 6.26 |
| population, dark | 11.82 | 6.08 | 5.49 | 8.14 | 8.79 | 13.66 | 9.10 |
| index, dark | 11.83 | 7.08 | 5.49 | 8.14 | 8.83 | 13.69 | 10.58 |
| comparator, dark | 12.31 | 6.59 | 5.72 | 8.47 | 9.19 | 14.08 | 9.47 |
| outcomes, dark | 11.77 | 7.76 | 5.47 | 8.10 | 8.74 | 13.65 | 11.65 |

A list of an earlier query is muted by `EARLIER`, which reaches every element in it. Muted grey is 4.36:1 on Population in light, so a mark keeps `text-foreground!` and its fill; the rest of the title is muted. The number of a mark is page text too.

Error text on a fill also fails (4.38 light, 3.94 dark): none is put there. In simulated deuteranopia the Index and Comparator fills are almost one colour (colour difference 2.0 light, 3.3 dark), so the number is not optional.

- [ ] **Step 1: Failing tests** in `tokens.contrast.test.ts`, a describe "concept fills", for each theme and each of the four:
  - "page text on the %s fill is >= 4.5:1", also under `primary` at 0.1 (use `tint`), and on `muted`, the neutral fill.
  - "the %s ink on its fill is >= 4.5:1", and "the ring on the %s fill is >= 3:1".
  - "the %s fill is a utility": `index.css` holds its `--color-pico-…-soft` line.
- [ ] **Step 2: Run red.** `npm run test:run -- tokens.contrast`. Expected: FAIL, no triple `--pico-population-soft`.
- [ ] **Step 3: Implement.** Rewrite the comment above the PICO tokens in `index.css`: the ink is the letter of `ElementLabel` and, in Search, the number of a concept in its chip and the underline of its words; `-soft` is the fill under page text; never muted grey or error text on it. In rule 11 of `frontend-ux`:
  - "unless they show a status, AI or a PICO letter" → "unless they show a status, AI, a PICO letter or a concept's number".
  - The sentence on the four PICO colours → "A PICO hue (`pico-*`) names a concept, wherever that concept appears, and nothing else. It always stands with the letter (`ElementLabel`), the position number or the concept's name; in a title or an abstract the number stands at the first mark of each concept, and later marks have the fill and the underline only. `pico-*-soft` is its fill: page text on it, never muted grey. Outside Search only the letter chip uses the hues."
  - Add: "A state in Sources is an icon, words in `text-foreground` and the status at 10%; a number of results is never coloured."
- [ ] **Step 4: Run green**, the same command plus `ElementLabel`.
- [ ] **Step 5:** Gates. Commit `feat(search): a soft colour for each concept, and the rule for it`.

### Task 2: The hues, the header and "missed by"

**Files:** Create `frontend/lib/search/conceptHues.ts`, `conceptHues.test.ts`, `conceptSigns.ts` (same folder), `frontend/components/search/strategy/ConceptChip.tsx`, `frontend/test/components/conceptColour.test.tsx`. Modify `components/search/strategy/{StrategyView,ConceptList,ConceptBlock,ConceptHeader,StrategyCheckPane,KnownArticles}.tsx`. Test, modify: `test/components/KnownArticles.test.tsx`.

**Interfaces:**
- Consumes: the tokens of Task 1; `revision` of `StrategyDraft`. Produces:

```ts
// conceptHues.ts
export type Hue = 'population' | 'index' | 'comparator' | 'outcomes';
/** `of`: concept id → its hue; `null` = neutral, and it stays so. Ids of removed concepts stay until `revision` grows. */
export interface ConceptHues { revision: number; of: ReadonlyMap<string, Hue | null> }
/** Before any document: revision -1, no id. */
export const NO_HUES: ConceptHues;
/** The same object when nothing is new, so that it can be set while rendering. Another `revision` first forgets the ids not in `concepts`. */
export function assignHues(known: ConceptHues, revision: number, concepts: readonly Pick<Concept, 'id' | 'element'>[]): ConceptHues;
// conceptSigns.ts
export interface ConceptSign { id: string; name: string; number: number; hue: Hue | null }
/** In document order; `[]` for a text strategy or none. An id the map does not know is neutral. */
export function conceptSigns(document: StrategyDocument | null, hues: ConceptHues): ConceptSign[];
/** Whole class names: fill, its hover, ink, underline. `null` is the neutral set. */
export const HUE_CLASSES: Record<Hue, HueClasses>; export const NEUTRAL_CLASSES: HueClasses;
export interface HueClasses { fill: string; hover: string; ink: string; line: string }
export const classesOf: (hue: Hue | null) => HueClasses;
// ConceptChip.tsx: the number, drawn only (`aria-hidden`); the caller says the words.
export function ConceptChip(props: { sign: Pick<ConceptSign, 'number' | 'hue'>; on: 'page' | 'fill' }): ReactElement;
```

**Rules:**
- `StrategyView`, beside `chosen`, before the first `return`: `const [hues, setHues] = useState(NO_HUES)`; while rendering, `const next = assignHues(hues, revision, concepts ?? [])` and `if (next !== hues) setHues(next)`. It passes `signs` of the draft to `ConceptList`, and `signs` of `saved.document` to `StrategyCheckPane`, which hands them to `KnownArticles` here, to `PubmedRecords` in Task 3 and to `QueryText` in Task 4.
- No reset per project is needed: `ProjectView` draws `<ProtocolPage key={projectId}>`, so `StrategyView` starts anew.
- Chip: `size-5 rounded-md text-[11px] font-semibold tabular-nums`. On a page: soft fill, ink. On a fill: `bg-background`, ink. Neutral: `bg-muted text-foreground`, on a neutral fill `bg-background text-foreground`.
- Header: the fill goes on the button, with `rounded-md`, bottom corners square while open. `numberedConcept` stays as the `sr-only` text. Count and figure become `text-foreground`; an earlier figure has its word, "· earlier", and no other look. Focus keeps the app's ring, drawn outside the fill.
- `KnownArticles`: `missedBy` is split at `{{concepts}}` and the concepts are put in as nodes: chip on page, name, a comma between. Order and words as today. Found, limits and not in PubMed stay as they are, without colour.
- `assignHues` follows "Hues" above, in this order: forget on another `revision`; new PICO concepts (an absent holder of the hue is deleted from the map; with a present holder it is neutral, so a second concept of one element is too); then the others, in document order, with a hue that no id in the map holds, absent ids counted.

- [ ] **Step 1: Failing tests.** `conceptHues.test.ts`, one `revision` unless it says another:
  - "a PICO concept has its own hue even after a custom one": `[custom a, population b, index_models c]` → a `outcomes`, b `population`, c `index`.
  - "the others take free hues in document order": `[timing, outcomes, setting_and_intended_use]` → `comparator`, `outcomes`, `index`.
  - "the fifth concept is neutral": four PICO and a custom one → `null`; five custom ones → the fifth `null`.
  - "removal, undo, reorder and rename keep hues": after each call the hue of every id is the first one; a neutral fifth stays neutral after the first is removed.
  - "a hue of a removed concept is not given to a custom one": remove a, add custom d → d never has the hue of a.
  - "remove the last, add, Undo": only custom a (`outcomes`); `[]`; `[d]` → `comparator`; `[a, d]` → a `outcomes`, d `comparator`.
  - "a PICO concept removed and added again from the protocol has its own hue": population p1 removed, p2 added → p2 `population`. "and a later Undo of the old one moves nothing": `[p1, p2]` → p2 `population`, p1 `null`, also with a hue free.
  - "a PICO concept takes its hue from a removed custom one": custom a (`outcomes`) removed, `outcomes` b added → b `outcomes`.
  - "a PICO concept whose hue is taken is neutral until the page opens again": four custom present, then `population` added → `null`; `assignHues(NO_HUES, …)` of the same → `population`.
  - "a second concept of one element is neutral".
  - "another revision forgets what is gone and keeps what stays": revision 1 with `[]`, then new ids → as at first sight, the old ids gone; revision 1 with one known custom id among new ones → that id keeps its hue.
  - "other ids without another revision do not restart the map": the old ids are still held. "no concept leaves the map alone" and "nothing new gives the same object" (`toBe`).

  `conceptColour.test.tsx`, through the harness:
  - "a header is filled with its concept's hue and keeps its number": Population, custom, Index → the buttons hold `bg-pico-population-soft`, `bg-pico-outcomes-soft`, `bg-pico-index-soft`; drawn "1", "2", "3"; names still start "Concept 1", "Concept 2".
  - "removing a concept keeps the hues, and Undo brings its own back": five concepts, the second with a term (without one no Undo is offered); remove the second → the others unchanged and the fifth still `bg-muted`; the numbers close up; Undo → as at first.
  - "Use Population after its removal gives its colour again": remove Population, press **Use Population** → the header holds `bg-pico-population-soft`; with no term in it, and with one and Undo after.
  - "Start over starts the colours again": a custom concept with `outcomes`, Start over, **Build from your question** (the read offers concepts), Add a concept → the new custom one has `bg-pico-outcomes-soft` again, not the next hue.
  - "a renamed concept keeps its hue". No test of a reorder here: only another version changes the order, and the next test has it.
  - "a colleague's change keeps hues": a 409 with a document that has the same ids in another order and one more; Use the other version → the ids known keep theirs.
  - "hues survive a hidden view and are stored nowhere": switch to Document and back → the same; no PUT body, `localStorage` or `sessionStorage` holds `population-soft` or `hue`.
  - "a text strategy has no colour": no element with a class matching `/pico-/`.
  - "no muted grey stands on a fill": no `.text-muted-foreground` and no `.text-destructive` inside a header button.
  In `KnownArticles.test.tsx`, "found, missed by one concept, missed by the limits, not in PubMed" changes one line: the row of 222 has the text `Missed by 1Population`, the "1" is `aria-hidden` and holds `bg-pico-population-soft` when the concept's element is `population` (the harness concept has `element: null`: give this case an element). Add "missed by two concepts names both, each with its number". "in text mode a missed article names no concept" stays unedited.
- [ ] **Step 2: Run red.** `npm run test:run -- conceptHues conceptColour KnownArticles`. Expected: FAIL, `conceptHues` cannot be resolved; no class `bg-pico-population-soft`; the row reads `Missed by Population`.
- [ ] **Step 3: Implement. Run green**, plus `ConceptAccordion ConceptCounts ConceptList StrategyView StrategyNarrow`: unedited, but for a test that asserts `bg-muted` on the chip, which now asserts it on a neutral concept.
- [ ] **Step 4:** Gates. Commit `feat(search): each concept has its colour and its number`.

### Task 3: The words in titles and abstracts

**Files:** Create `frontend/lib/search/conceptWords.ts`, `conceptWords.test.ts`, `frontend/components/search/strategy/MarkedText.tsx`, `ConceptKey.tsx`. Modify `components/search/strategy/{PubmedRecords,StrategyCheckPane}.tsx`, `components/screening/StructuredAbstract.tsx`, `frontend/index.css`, `lib/copy/strategy.ts`. Test, modify: `test/components/PubmedRecords.test.tsx`, `PubmedRecords.lastPage.test.tsx`.

**Interfaces:**
- Consumes: `ConceptSign`, `classesOf`, `ConceptChip` (Task 2). Produces:

```ts
export interface Piece { text: string; conceptId: string | null }
/** Compiles the terms once; the function it gives is pure. The joined `text` of the pieces is the input, character by character. */
export function wordFinder(concepts: readonly Concept[]): (text: string) => Piece[];
// MarkedText.tsx
/** `earlier`: the texts read before this one as one whole; a concept marked there has its number already. */
export function MarkedText(props: { text: string; earlier?: readonly string[]; find: (text: string) => Piece[]; signs: ConceptSign[] }): ReactElement;
// StructuredAbstract.tsx: one optional prop, for the text of sections, not for labels; `earlier` = the sections before
interface StructuredAbstractProps { abstract: string; renderText?: (text: string, earlier: readonly string[]) => ReactNode }
```

**Rules:**
- Words of a text come from one constant pattern, `/[\p{L}\p{N}\p{M}]+/gu`, with their offsets in the text as given. Each word is folded alone (`normalize('NFD')`, marks `\p{M}` out, `toLowerCase()`), so offsets never move.
- Terms are cut the same way, `*` kept inside a word. A term word followed in the term by a full stop, before its next word, keeps that, as it keeps any other sign that does not join: only after such a word may the same signs stand in the text, in a nearby term too. A term with no word left, or with under four characters before its first `*`, is dropped.
- Terms are indexed by their first folded word (a nearby term by each of its words); terms that start with a `*` word are indexed by the first four characters of it. So each word of the text looks up few terms, and work grows with the length of the text. A `*` word is tested by looking for its fixed parts from left to right with `startsWith`, `indexOf`, `endsWith`: no pattern, no going back.
- A match gives its words to the concept if no earlier concept has them. Neighbouring words of one match and one owner become one piece, with what stands between them.
- `mark`: `fill`, `border-b-2` and `line` of `classesOf`, `text-foreground! rounded-t-[3px] px-0.5 box-decoration-clone` (important: `EARLIER` would mute it), `role="none"`. `data-n={number}` and the class `concept-number` only on the first mark of the concept: none in `earlier`, none before it in `text`. `MarkedText` works that out from its props while rendering; nothing is written to a ref or shared between sections.
- `index.css`, one rule used by Tasks 3 and 4, **outside every `@layer`**, after `@layer utilities`:

```css
/* The number of a concept beside its words. Drawn only: not copied, not read. */
.concept-number::after { content: attr(data-n); content: attr(data-n) / ""; font-size: 10px; font-weight: 600; vertical-align: super; line-height: 0; margin-inline-start: 1px; color: hsl(var(--foreground)); }
```

  Inside a layer, any Tailwind `after:` utility on the element would replace its `content` and the number would be gone; so the rule is outside, it holds the colour itself, and no `after:` utility stands on these elements.
- The finder is built from `saved.document`, once per document, in `StrategyCheckPane`: `PubmedRecords` has no document, so it gets `find`, `signs` and the key's concepts as new props. While the list is of an earlier query it stays muted as today, and marks follow the saved strategy.
- `ConceptKey`: the only key of the pane, one wrapping line above the records, outside the `ul` that dims, a `ul` named `strategy.conceptsKey`, chip on page and name, only concepts with a term. None for a text strategy, no rows or no concept with terms.

- [ ] **Step 1: Failing tests.** `conceptWords.test.ts`, each also asserting that the pieces join to the input:
  - "a word, a phrase, nearby words in both orders": `heart failure` marks "Heart failure" as one piece; nearby marks "failure heart"; a phrase does not.
  - "case, accents and hyphens": `sjogren` marks "Sjögren" composed and decomposed, whole; `heart-failure` and `heart failure` mark each other.
  - "a part of a word is not marked": `art` in "heart". "a sentence end parts a phrase": `heart failure`, "heart. Failure".
  - "a term with its own full stop marks the same text": `E. coli`, `S. aureus`, `St. John's wort`, each one piece; `E. coli` does not mark "E: coli"; `E. coli infection` does not mark "E. coli. Infection".
  - "wildcards": `cardi*` marks "cardiology"; `heart fail*` marks "heart failing"; `type 2*` marks "type 2a"; `wom*n` and `car*` mark nothing (under four characters); `covid-19*` marks "COVID-19".
  - "a MeSH heading is marked by its own words": `Diabetes Mellitus, Type 2`; "type 2 diabetes" has no mark.
  - "a word of two concepts takes the first": concept 1 `failure`, concept 2 `heart failure` → "heart" is 2, "failure" is 1.
  - "markup and symbols stay": `<i>E. coli</i> & 𝛽-blockers 😀` joins to itself.
  - "a hostile term ends": `aaaa*a*a*a*a*b` with 60 stars on a word of 100,000 "a", and 1,000 terms on 20,000 words, inside the default test timeout.
  - "no concept, no term, empty text" → one plain piece, or none for "".
  `PubmedRecords.test.tsx`:
  - "the words of a concept are marked in the title and the abstract": two concepts; each `mark` has its soft fill and its underline; an opened abstract too, its section labels not.
  - "the number stands at the first mark only": a title with concept 1 twice and concept 2 once → `data-n` and `concept-number` on the first of each, fill and underline on all three; the abstract starts again: a structured one with concept 1 in two sections has it in the first section only, and a neutral concept follows the same rule.
  - "the title button is named by the title": the accessible name holds the title as sent, with no number; no element has the role `mark`.
  - "a title with no word of the search is plain and says nothing", "a pasted query marks nothing and has no key", "the key names the concepts that have terms", and it is not inside the muted `ul`.
  - "a title with markup is shown as text" stays, and now also has a mark beside the markup, with no `img`.
  - Add to the abstract's own test, or create it beside the component: "without the prop nothing changes" (the DOM of a structured and a plain abstract equals a stored string).
- [ ] **Step 2: Run red.** `npm run test:run -- conceptWords PubmedRecords StructuredAbstract`. Expected: FAIL, `conceptWords` cannot be resolved; no `mark`.
- [ ] **Step 3: Implement. Run green**, plus `RecordBody TitleRecord` (the tests of `ScreeningParts` and `RecordFrame`), unedited, and `PubmedRecords.lastPage`, which draws the component itself: it only gains the new props.
- [ ] **Step 4:** Gates. Commit `feat(search): the words of each concept are marked in titles and abstracts`.

### Task 4: Show the query

**Files:** Create `frontend/lib/search/queryParts.ts`, `queryParts.test.ts`, `frontend/components/search/strategy/QueryText.tsx`. Modify `StrategyCheckPane.tsx`. Test, modify: `test/components/StrategyCheckPane.test.tsx`.

**Interfaces:**
- Consumes: `Piece` and the rule `.concept-number` (Task 3), `ConceptSign`, `classesOf` (Task 2). Produces:

```ts
/** `queryText` cut at its concepts, or `null` when they are not found with certainty. The pieces join to `queryText`. */
export function queryParts(document: StrategyDocument, queryText: string): Piece[] | null;
export function QueryText(props: { document: StrategyDocument; queryText: string; signs: ConceptSign[] }): ReactElement;
```

**Rules:**
- A term as the server prints it: MeSH `"H"[mh]`, or `"H"[mh:noexp]` when `narrower` is false; nearby `"t"[tiab:~0]`; a word with `*` made only of letters, digits, `-` and `*` → `t[tiab]`; else `"t"[tiab]`. A concept: `(a OR b)`, each printed term once, in order; one without terms is left out.
- `core` = the concepts joined by ` AND `. With `k` = 0, 1 or 2 opening brackets before it, exactly one of these must hold:
  - `k` = 0: the text is `core`, and the document has no limit.
  - `k` = 1: after it stands `) AND ` or `) NOT (`, and the document has a limit.
  - `k` = 2: after it stands `) AND `, the text ends with `) NOT ("Animals"[mh] NOT "Humans"[mh])`, and `limits.humans` is set.
- Anything else, a text strategy or no concept with terms → `null`, and `QueryText` draws one text node.
- The parts are slices of `queryText`. The printed form is used to search and is then dropped. Comment in the file: this is not a renderer; when it and the server differ, the query is plain.
- Drawn in the `<p>` of today (`max-h-64 overflow-y-auto whitespace-pre-wrap`), each part a `span` with fill, underline, `box-decoration-clone`, `concept-number` and `data-n`: a concept is one part, so every part has its number. No key here: the one above the records is enough. The compare dialog, the peer review and Sources show queries plain.

- [ ] **Step 1: Failing tests.** `queryParts.test.ts`:
  - "each golden query of the server is cut and joins to itself": the literals of `backend/tests/unit/test_pubmed_renderer.py`, copied with a comment that names it: two concepts; a wildcard, one with a hyphen, a wildcard phrase, `a/b*`; a repeated term; an empty concept between two; dates; humans alone; "everything".
  - "the parts are the concepts": for "everything", two parts with ids, and the brackets, ` AND ` and limits in pieces without id.
  - "one character off is plain": a space more, another order, a term missing, text after `core` without a limit, a limit in the text that the document lacks → `null`.
  - "a term that holds the text of another concept": concept 1 has the word `a) AND (b` → ids still in place, or `null`; never a wrong cut.
  - "a text strategy is plain".
  `StrategyCheckPane.test.tsx`: "the count with its date" (a pasted query, `selector: 'p'`) stays unedited. New: "the query is cut by concept and its text is the server's": `p.textContent` is `saved.query_text`, two spans with their fills and `data-n`; "the pane has one key": query open and records shown → one list named "Concepts"; query open and no records → none; "a query that cannot be cut is shown plain": the harness serves another `query_text` → no span, the same text.
- [ ] **Step 2: Run red.** `npm run test:run -- queryParts StrategyCheckPane`. Expected: FAIL, `queryParts` cannot be resolved; no span in the `p`.
- [ ] **Step 3: Implement. Run green.** The backend's file is read, not changed.
- [ ] **Step 4:** Gates. Commit `feat(search): the query shows which part is which concept`.

### Task 5: The states of Sources

**Files:** Create `frontend/components/search/SourceState.tsx`. Modify `frontend/lib/search/rowStatus.ts`, `components/search/{SearchListRow,SourceRow}.tsx`, `test/tokens.contrast.test.ts`. Test, modify: `lib/search/rowStatus.test.ts`, `test/components/{sourcesRows,SearchSection}.test.tsx`.

**Interfaces, produces:**

```ts
export type SourceTone = 'planned' | 'running' | 'done' | 'attention' | 'failed' | 'plain';
export interface RowStatus { text: string; notes: string[]; tone: Exclude<SourceTone, 'planned'> }
export function SourceState(props: { tone: SourceTone; children: string }): ReactElement;
```

**Rules:**
- The table "States of Sources". `rowStatus` decides the tone where it decides the text, so the two never part. An earlier run that failed or is incomplete keeps its line on the parent row (`earlierUnfinished`); that line gets the `attention` icon, no pill of its own.
- Pill: `inline-flex items-start gap-1.5 rounded-md px-1.5 py-0.5 text-foreground`, a long reason wraps in it; the icon is `size-3.5 shrink-0 mt-0.5 text-<status>` (in `index.css` it already paints the text token), `aria-hidden`. The words are one text node. Notes stay below, muted, on the page.
- Row order, actions, folds and copy do not change. A withdrawn row keeps its struck name.
- Contrast, computed on 2026-12-27 (tint at 10%; lowest of page and muted ground): words, light 15.70 success, 16.91 warning, 16.45 info, 15.37 destructive; dark 12.22, 12.14, 12.51, 14.23. Icon, light 5.08, 4.63, 4.55, 4.19; dark 5.69, 6.08, 4.70, 4.76 (needs 3:1). Muted grey fails on tints over muted (4.17 to 4.46 in light), so no muted text in a pill. In dark the destructive tint is almost the page (1.03:1): icon and words carry it.

- [ ] **Step 1: Failing tests.**
  - `rowStatus.test.ts`: the `it.each` table gets a column with the tone for each case it has; add "any note asks for attention" (all imported, one refused) and "0 results has no colour" (`plain`).
  - `sourcesRows.test.tsx`: "each state has icon, words and tint": planned Embase, importing, all imported, part, failed, not searched → class of the pill, one `svg[aria-hidden]`, words as before by `getByText`. "a withdrawn run has no colour". "an earlier unfinished run shows its line with the warning icon": a group with an earlier failed run under an imported newest one → the line has one `svg[aria-hidden]` in `text-warning` and no pill fill (no class matching `/bg-warning/`); the newest keeps its `done` pill.
  - `SearchSection.test.tsx`: unedited but for a query that asked the text by `selector: 'p'`.
  - `tokens.contrast.test.ts`: "page text on bg-<status>/10" also over `card` and `muted`; new "the state icon on its tint is >= 3:1".
- [ ] **Step 2: Run red.** `npm run test:run -- rowStatus sourcesRows SearchSection tokens.contrast`. Expected: FAIL, `tone` undefined and no pill. The new contrast cases pass at once: they guard the values.
- [ ] **Step 3: Implement. Run green**, plus `sourcesPubmed sourcesFresh sourcesMenus ChangeSearch`, unedited.
- [ ] **Step 4:** Gates. Commit `feat(search): the state of a source has an icon and a tint`.

### Task 6: The whole redesign, end to end, docs and the release list

**Files:** Modify `frontend/e2e/flows/search-planning.ui.e2e.ts`, `frontend/e2e/_fixtures/pubmed-route.ts`, `docs/ROADMAP.md`, `docs/reference/current-strategy.md`, and the frontmatter of the plans and the spec.

- [ ] **Step 1: The flow.** PubMed is stubbed at the API; strategy, protocol and resolver are real. The stub's records hold words of the two concepts, one title with none and one with markup. `pubmedRoute` answers `known-articles` with no article today: it gets an answer for the known one.
  - "build, save to protocol, run from Sources" is the flow of the whole redesign. In order: Planning > Search on an empty protocol → **Build a search** ("Build from your question" needs a saved question), **Add a concept** → a phrase and a nearby term in one concept, a word in the next → total, figures of the concepts → **Best match**, a record opened → a known article checked → Show the query → databases and dates in Where and when to search → **Save to protocol**, "Same as the protocol" → document, **Fill it in myself** (the start box is still offered): the text is there → **Go to Sources** → planned rows → **Run and import** → the state of the row → PRISMA counts it → a term changed in Search → "Different from the protocol", and the line in Sources. Add the steps that the earlier slices left out; do not copy a step that has its own case.
  - New: "one colour links a concept, its words and its query": the computed `background-color` of the header, of its `mark` and of its part of the query are one value, and another for the second concept; `data-n` of the first mark in a title and of the query part is the header's number, and a second mark in that title has none; remove the first concept, Undo: the same value.
  - New: "the query is copied as the server wrote it": select the query, copy, and the clipboard text equals `query_text` of `GET /search-strategy` (as `protocol-again.ui` reads the clipboard).
  - New: "colour is not the only sign": `page.emulateMedia({forcedColors: 'active'})` → header, first mark, query part and state pill keep number, underline or words (`border-bottom-width` 2px, `::after` content), with a screenshot; then both colour schemes with axe (`violations` of `draft-route.ts`) on the workspace and on Sources: no violation.
  - "a viewer reads" and "by keyboard alone, and on a phone" run with the coloured page; "reads records of the strategy" finds titles by accessible name, unchanged.
  - Each test ends with the checks of the flow today: console clean, no term in `page.url()`, `localStorage`, `sessionStorage`.
- [ ] **Step 2: Run.** `npm run test:e2e:local -- flows/search-planning flows/shell-frame flows/articles flows/protocol flows/screening` (with `flows/`: a bare `search-planning` also matches the path of a worktree of that name and runs everything). Expected: all pass. Only `search-planning` was edited. A failure of the app is fixed in the owning task's files, with a unit test first.
- [ ] **Step 3: Docs.** Read each line first; `sources` may have fixed it.
  - ROADMAP, "General RCT & additional review-type parity": the bracket on databases says that PubMed and ClinicalTrials.gov run in prumo and that the other planned databases show in Articles > Sources, where their searches and files are logged. "The current Protocol is one page" gains that Search is a view of it.
  - ROADMAP, "Direct database search and query builder" is under "Deferred non-goals", though both exist. It moves to the shipped entries as `[x]` with this spec's link; what stays deferred is one line: running searches in other databases.
  - `current-strategy.md`: one sentence, that colour is drawn by the page and never stored. No other addition.
  - `git grep -n -i "stay outside\|tab=search\|Review > Search" -- docs/ROADMAP.md docs/reference docs/how-to docs/superpowers/design-system backend/AGENTS.md frontend/AGENTS.md`: every hit that the redesign made false is corrected.
  - Plans `server`, `place`, `titles`, `workspace`, `sources`: `status: shipped`. This plan and the spec: `in_progress`, set to `shipped` after production is checked.
  - `bash scripts/docs/check-frontmatter.sh`. Expected: "Frontmatter check passed for all tracked docs."
- [ ] **Step 4: Browser check** with the `design-review` skill, a screenshot of each; five concepts (Population, Index, a custom one, Timing, Outcomes). Reload the page after building them: then the custom one has the Comparator hue and Timing is neutral.

  | Where | Look at |
  |---|---|
  | desktop 1440 | headers in line; fill only on the header; the AI panel is told apart from the header above it, inside Population **and inside the custom concept** (the Comparator fill is the nearest to the AI tint, colour difference 5.3 in light), in light, dark and deuteranopia; if they read as one block, a hairline between them, not another hue; titles still read easily with marks; one filled button |
  | 1024, sidebar open | key and pills wrap, nothing is cut |
  | 390 | marks that break over two lines keep fill and underline; no sideways scroll; targets 44 px |
  | light and dark | fills visible, text and numbers clear; hover, focus ring and selected text over a fill and a mark |
  | forced colours | number, underline, icon and words left; focus seen |
  | deuteranopia (browser's simulation) | Index and Comparator look alike: the number tells them apart in header, first mark of a title, key, query, missed by |
  | copy | a title, an abstract and the query pasted as plain text: no number in them |
  | print | light theme from either one, every page, underline and words left |
  | reader (VoiceOver) | titles read without "highlighted" or numbers; the header says "Concept 2"; the state of a source is its words |
  | reviewer, viewer | the same colours; a viewer has no action |
  | elsewhere | Screening's title and abstract, the protocol document and board as before |

- [ ] **Step 5: Gates**, `npm run test:run`, `git diff --stat origin/dev -- backend` prints nothing (or only `backend/AGENTS.md`). Commit `test(search): the whole search planning flow, in colour`. The PR says: frontend only, either order of deploy, hues never stored; and it names the exception of spec section 6, the PICO concept that can be grey, and the number at the first mark only.
- [ ] **Step 6: Production list**, put in the PR text. Whoever promotes follows the `deploy-release` skill; this slice adds nothing to its steps. **Read only:** we make no run, save, edit, account or project in production. It is checked in a project that has a strategy and that the owner names, opened as it is; a strategy saves by itself, so nothing is typed there. What the project does not hold is written down as not seen: Step 1 proved it.
  1. Release: `/health` answers; web and worker run the promoted commit; the migrations of `server` are applied; `NCBI_EMAIL` is set in `prumo-web` (its presence only, never its value); the Vercel build is the promoted commit.
  2. Search: the strategy opens with its terms; the total, the figures per concept, Best match and Random 10 answer from the real PubMed (they read and store nothing in the project); the PubMed credit and privacy line stand there.
  3. Colour: header, words, query and missed by agree, in light and dark, and at 390 px.
  4. Protocol: the state line beside the total and the document's text say the same; **Save to protocol** is seen, not pressed.
  5. Sources: rows, states and folds of the searches already there; **Run and import** is seen, not pressed.
  6. Old links `?tab=search`, `&searchPanel=paste`, `&searchTab=strategy` land in the right place.
  7. Only with accounts that already exist: a viewer reads and has no action; a stranger gets 404.
  8. After an hour: no new error in the web and worker logs for the search routes, and no 429 beyond the quotas.

  Any failure of 1, 2, 4 or 5 → the skill's rollback, then a fix through `dev`.

  **Optional check, offered to the owner and done by the owner:** one real PubMed run, under 50 records, in a project of the owner's choice: it ends as "N imported", PRISMA counts it once, and the owner withdraws it after. The PR text names it as optional; the release does not wait for it.
