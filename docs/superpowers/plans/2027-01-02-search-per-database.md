---
status: in_progress
last_reviewed: 2027-01-02
owner: '@raphaelfh'
---

# A search query for each database: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkboxes.

**Goal:** usual databases in one click, one query per database, converted from the PubMed text.
**Architecture:** `protocol_metadata.database_queries` (JSONB, no migration) is one more protocol field of a new kind,
`queries`. A pure TypeScript converter works on the form's text. The strategy's block draws both fields in tabs.
**Tech stack:** FastAPI, Pydantic 2, pytest; React 19, react-hook-form, zod, Radix, vitest, Playwright.
**Spec:** `docs/superpowers/specs/2027-01-02-search-per-database-design.md` (the authority; read it whole).

## Global constraints

- All work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-per-database`; frontend commands from its root.
- English only; UI copy in `frontend/lib/copy/`; every copy string as the spec words it. No model name in commits; they end with
  `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Red test first. No dead code (knip in both modes, `check_copy_keys.py`, vulture). Never edit generated types by hand.
- Query text never in a log, a server message or an error. No real AI model, no call to a database site.
- No new dependency. No migration. Never `git stash`, `db-fresh`, `reset-db`, `supabase db reset`. Stage named paths only.
- Entry shape: `{query: string, state: 'written' | 'converted' | 'edited', base: string}`.
- Bounds: 20 entries; name 1 to 120; query 1 to 50,000; base 32; 200,000 characters of query in all.

## Review focus

1. A query with `\r\n`, tabs, curly quotes or a non-breaking space (pasted from Word): read as the plain one. Task 2.
2. `heart and lung[tiab]` and "Signs and Symptoms": a small-letter operator inside a phrase or quotes is not an operator
   in quotes; outside them PubMed reads it as one. Task 2.
3. A database name with a dot or `__proto__` as a map key: stored and read as any other. Tasks 1 and 3.
4. Typing fast in a tab and then switching tabs: nothing typed is lost, the cursor does not jump. Task 4.
5. A phone at 375 px with eight databases: the tabs wrap, nothing is cut. Task 5.

## Task 1: the field on the server

**Files:** modify `frontend/lib/protocol/fields.ts` and `frontend/lib/copy/protocolFields.ts` (only the registry row, control `queries`,
and its label "Search strategies for other databases", which `test_protocol_labels.py` reads; the typecheck is green again in Task 3),
`backend/app/schemas/{project_protocol,protocol}.py`, `backend/app/services/{protocol_fields,
protocol_history,protocol_labels,protocol_word_content}.py`, `backend/app/api/mcp/tools/project_details.py`; generated
`frontend/types/api/*`. Tests beside the existing ones of each file.

**Produces:** key `protocol_metadata.database_queries`, kind `queries`; schema `DatabaseQuery`; `keep` up to 69.

- [ ] Failing tests, then code, for:
  - `canonical_value(key, raw)`: defaults filled, unknown entry keys ignored, blank, non-text and malformed entries left out,
    non-mapping gives `{}`; an unknown `state` reads as `written`.
  - `merged_columns` with an edit of `funding` keeps the stored map exactly (malformed entries and a missing key included); with an edit of
    the map it writes the canonical one.
  - `submitted_values` fills `state` and `base` of a partly sent entry. `field_is_empty` is `not value`.
  - Write refusals: each bound, an unknown key, an empty name. No message holds a database name or query text, on the page's save
    and on the save from Search (assert on both response bodies; `test_a_refused_key_is_not_repeated` is the pattern).
  - `printed(key, map)`: entries sorted by name, blocks joined by an empty line, each `Name (converted from PubMed, not run on
    the site):\nquery`; `Name:` for `written`; `converted from PubMed, then edited, not run on the site` for `edited`; `None` when empty.
  - Word: after the strategy one uncut labelled block per entry, nothing without entries; the "Not yet decided" test excludes this field;
    an amendment row prints and cuts at 4,000.
  - Save, read, versions, restore to a version without the key, clash with both sides, `keep`; MCP write replaces the map, `{}` clears it,
    leaving the key out keeps it; the tool text says so.
  - Pins: 69 fields, 9 in searches, `never: 5`, `_FILLED`.
- [ ] `npm run generate:api-types`; `make lint-backend`; the touched test files pass; a second
      `bash scripts/generate_api_types.sh` leaves no diff.
- [ ] Commit `feat(protocol): a search query for each database, stored with the protocol`.

## Task 2: the converter

**Files:** create `frontend/lib/search/convert/{parse,render,convert}.ts` and tests. Pure, no imports from components.

**Produces:**

```ts
export type Target = 'embase' | 'central' | 'scopus' | 'wos' | 'lilacs';
export type Conversion =
  | {ok: true; query: string; notesLeft: boolean}
  | {ok: false; near: string};
export function convertFromPubmed(text: string, target: Target): Conversion;
export function isTarget(source: SearchSource): source is Target;
/** Of the query found in the text, spaces collapsed; null when none can be read. */
export function fingerprint(text: string): string | null; // at most 32 characters
export const MARK: RegExp; // /⟦not converted: [^⟧]*⟧/g
```

Tree: `Or | And | Not` nodes over `Term {words, field: 'tiab'|'ti'|'ab'|'ot'|'mh', explode, major, near?: number}` and `Mark {original}`.
Operators associate to the left as PubMed reads them; the same operator in a row is one flat node; a mix is printed in parentheses.

- [ ] Golden tests: every cell of the spec's table in section 5 (rows by targets), written out as literals.
- [ ] Tags read: `tiab`, `title/abstract`, `ti`, `title`, `ab`, `abstract`, `tw`, `text word`, `ot`, `other term`, `all`, `all fields`, `mh`, `mesh`,
      `mesh terms`, `majr`, `mesh major topic`, each with `:noexp` where PubMed has it, `tiab:~n`, `ti:~n`; any case, with or without a space before.
      Known but marked: `dp`, `la`, `pt`, `sh`, `nm`, `ad`, `au`, `ta`, `pmid`, `sb`, `filter` and their long names; a date range keeps both ends
      in one mark. An unknown tag is an error.
- [ ] The shape of text from the spec (header, block, `AND` on its own line, block, blank line, two sentences of notes) for the five targets,
      with `notesLeft: true`. Numbered lines. `a OR b AND c` is printed `(a OR b) AND c`. A space inside parentheses or a missing one.
- [ ] `NOT ("Animals"[mh] NOT "Humans"[mh])`: Embase `NOT ('animal'/exp NOT 'human'/exp)`, CENTRAL and LILACS with their headings, Scopus and
      Web of Science one mark for the whole removed part.
- [ ] An error, with `near`: unbalanced parenthesis, two terms in a row, operator at an end, an Ovid line (`exp Asthma/`, `.ti,ab.`), prose alone.
- [ ] Review focus 1 and 2. Property test with a small seeded generator (no dependency): each term's words, or its original inside a mark, are in
      the output; the same input gives the same output; parentheses balance. No wall-clock limit: 50,000 characters convert inside a generous
      2 s ceiling that only a quadratic reader would miss.
- [ ] Commit `feat(search): convert a PubMed query for five other databases`.

## Task 3: the field on the page's data layer

**Needs** tasks 1 and 2. **Files:** modify `frontend/components/protocol/StartingTextMenu.tsx`, `frontend/lib/search/sourceNames.test.ts`
(its "every name the protocol suggests" reads `usualDatabases` and the shortcut), `StartingTextMenu.test.tsx`, `startingTexts.test.ts`, `frontend/lib/protocol/{fields,rules,prosperoMarkdown,startingTexts,frames,fieldTarget}.ts`,
`frontend/components/protocol/ChangeList.tsx`, `frontend/components/protocol/ProtocolSection.tsx`, `frontend/lib/copy/protocol*.ts`,
`frontend/test/helpers/protocolFixtures.ts`; create `frontend/lib/search/databaseId.ts`, `frontend/lib/protocol/databaseQueries.ts`.

**Produces:**

```ts
export const databaseId = (name: string): string;
export type DatabaseQuery = Required<components['schemas']['DatabaseQuery']>; // from the generated types
export type DatabaseQueries = Record<string, DatabaseQuery>;
export interface QueryTab {id: string; name: string; entryKey: string | null; listed: boolean; target: Target | null}
export function tabsOf(databases: string[], queries: DatabaseQueries): QueryTab[]; // skips only names of the LIST that are PubMed; a PubMed spelling in the map is an unlisted tab
export function typed(queries, tab, text): DatabaseQueries; // states of the spec; blank removes
export function kept(queries, tab, base): DatabaseQueries;
export function converted(queries, tabs, pubmed): {ok: true; queries; filled: string[]; left: string[]; notesLeft: boolean} | {ok: false; reason: string};
export function noticesOf(entry, target, todaysBase): {changed: boolean; marks: number; headings: number; words: boolean};
export function usualDatabases(type: string): {items: readonly string[]; note?: ProtocolTextsCopyKey};
export function missingUsual(type: string, databases: string[]): string[];
```

- [ ] Failing tests, then code: `sameValue` deep and free of key order for `queries` (an untouched form with a map is not edited), `{}` as the empty
      value, deep copy, `contentCount` by entries, every bound in `rules.ts` with the database named, and the old API (`undefined`) never sends the key.
- [ ] Red unit tests of its own for each produced function: one tab for two spellings, `other` names matched trimmed and without case, entries left
      over come last with `listed: false` (a PubMed spelling among them), every state change of `typed` and `kept`, no `changed` for `written`, the bulk conversion fills
      only empty or `converted` tabs, and over any bound returns `ok: false` with nothing written.
- [ ] Change list and clash view by database: added, removed, replaced, state or base alone in words. PROSPERO after "Search strategy".
- [ ] `insertion` drops duplicates by `databaseId`; the `dbUsual` option and copy key go, its lists feed `usualDatabases`; the shortcut stays. With it
      go the branches only it used: `text` is required, `if (option.text)` and the `shortcut` parameter of `tellAdded`. The registers note moves to the chips.
- [ ] `ProtocolSection` gives the key no block; the `it.each(ALL_KEYS)` of `ProtocolDocument.test.tsx` gets a `queries` case in Task 4, and is the one
      known red until then. `fieldTarget` sends it to the document. Fixtures: `emptyOf`, `sampleValue`, `flatten`, `refused`.
- [ ] `npm run typecheck`, the touched tests, `npm run lint`. Commit `feat(protocol): the page reads and compares a query for each database`.

## Task 4: chips and tabs

**Needs** task 3. **Files:** create `frontend/components/protocol/{UsualDatabases,StrategyTabs,DatabaseQueryPanel}.tsx` and tests; modify
`ProtocolField.tsx`, `ProtocolDocument.test.tsx`, `frontend/hooks/protocol/useGoToField.ts`, `frontend/lib/copy/protocolSearch.ts`.

- [ ] `UsualDatabases` under the field `databases` (document and Search panel), as the spec words it; chips are `Button` `outline` `xs` with a plus
      icon; the focus stays on the next chip, or the field's box when none is left; an addition is announced.
- [ ] `StrategyTabs`: the PubMed tab keeps today's textarea, its id and `StrategyFieldLine`; the other tab's textarea has
      `fieldId('protocol_metadata.database_queries')`. Tabs use `ui/tabs`, in a list that wraps. "Go to field" always
      asks which tab to open, also when a database tab is already on screen: the first with an error or a difference from what is stored, else the first with
      a query. Red tests: an unchanged Scopus tab open and Embase edited; the fallback; `search_strategy` asked with a database tab open.
- [ ] A read without the key and with several databases draws today's single textarea: no tabs, no convert button, nothing sent.
- [ ] Every row of the spec's state table, both dialogs (`ui/alert-dialog`) with both answers and the focus back on the button, the bulk conversion and its
      toasts, "Keep this text", "Remove", typing and clearing, reader, AI mark, error under the box, buttons off while `doc.saving`, a clash or a draft.
- [ ] Save, reload and clash through the fake server. Commit `feat(protocol): usual databases in one click and a query tab for each`.

## Task 5: the real stack and the docs

- [ ] `frontend/e2e/flows/protocol-database-queries.ui.e2e.ts`: test 8 of the spec, plus 375 px with eight databases and a dark screenshot.
- [ ] `docs/reference` page that lists the protocol's fields, if one does. Commit `test(e2e): a query for each database`.
- [ ] `/design-review` of Protocol > Searches, light and dark, 375 and 1280 px; fix what it finds.
- [ ] Whole gate before the PR: `npm run test:run`, typecheck, lint, both knip modes, `check_copy_keys.py`, vulture, `make test-backend`,
      `scripts/generate_api_types.sh` with no diff, and the gate of `scripts/ship.sh`.
