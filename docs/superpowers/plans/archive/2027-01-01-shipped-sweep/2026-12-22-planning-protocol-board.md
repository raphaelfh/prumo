---
status: shipped
last_reviewed: 2026-12-22
owner: '@raphaelfh'
shipped_on: 2026-12-23
---

# Criteria board (slice `board`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1139.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Protocol tab gains a second view that shows the same eligibility criteria in one column per PICOTS element, where a criterion moves between elements by drag or by a menu and never changes side. The rail and the top bar that lead to it become readable at every width.

**Architecture:** The board is another body of the page that already exists: `ProtocolBody` draws the start box, the document or the board from the URL, over the one form and one ledger of `useProtocolDocument`, so nothing is copied, saved or guarded twice. A move is one pure function that returns the two new lists; the menu and the drag both call it. The destination is a column, never a list, so changing Include into Exclude cannot be expressed. One rule is added to the ledger so that giving up the destination in a clash cannot make a moved criterion disappear.

**Tech Stack:** React 19 + React Compiler, react-hook-form 7.90, `@dnd-kit/core` 6.3 (already a dependency), Radix DropdownMenu, Tailwind 4, Vitest + MSW, Playwright + axe.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md): section 6.6; the board parts of 6.1 and 6.9 (one sentence of 6.9 is amended, ruling B21); section 8 item 3 (`board`); the `board` and `every UI slice` rows of section 9.

## Global Constraints

- **Seats are general engineers: read `$WT/.claude/agents/ship-implementer-frontend.md` first and work by it.** Load the skills it lists, and `frontend-ux` for Tasks 1, 2, 3, 5, 6 and 7. Where that file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/pp-board`, branch `claude/pp-board`, cut from `dev` after `document` merged. Absolute paths; `pwd` first; never push. It needs its own `npm ci`. Run everything from `$WT`.
- **Written against** the document slice at `553d1919`. Checked again at `8e1674e7`: only tests, one copy string ("Versions v12") and the roadmap differ. One open round there changes the clash part of `ProtocolNotices.tsx` (it shows both texts of each field) and `ProtocolHeaderActions.tsx`. Read those two and `protocol.ui.e2e.ts` as merged.
- **Red first.** Every named test is written and seen failing before the code it covers. A test that passes at once is reported as such, with a mutation that makes it fail.
- **No backend, no migration, no database, no generated types.** Never touch `backend/`, `supabase/` or `frontend/types/api/`. Never reset, stamp or migrate the shared local database.
- **Disjoint from `draft` and `connect`, which run at the same time.** Never edit `ProtocolPage.tsx`, `ProtocolStartBox.tsx`, `ProtocolNotices.tsx`, `useProtocolDocument.ts`, `lib/protocol/rules.ts`, `stores/protocolStartText.ts`, `lib/copy/protocolStart.ts`, `lib/query-keys/protocol.ts`, `test/helpers/protocolFixtures.ts`, `lib/copy/connectedApps.ts`, `lib/copy/oauthConsent.ts`, `components/reporting/`, `lib/reporting/`, `docs/how-to/`, `docs/ROADMAP.md`. This slice owns `lib/protocol/{ledger,fields}.ts`, `CriteriaField.tsx`, `lib/copy/navigation.ts`, `ProtocolBody.tsx`, `ProtocolPage.test.tsx` and `protocol.ui.e2e.ts`.
- **Two shared files.** `ProtocolHeaderActions.tsx` belongs to `connect`; this slice changes only how the missing total is drawn (Task 3), in a commit of its own. `ProtocolPage.test.tsx` is this slice's; `connect` changes one assertion there. This slice merges first; `connect` rebases on it and sets the widths of its own button.
- **No text is lost, none is overwritten unseen.** A move writes the destination before the source. No move, with any save of a colleague in between, may leave a criterion in no list. A criterion disappears only when someone removed it.
- **A move never changes Include into Exclude or back** (spec 6.6), by any input. No API in this slice accepts a destination side.
- **Forms.** One form, that of the page. Never RHF's `isDirty` or `dirtyFields`, never `form.watch()`; read with `useProtocolField` or `useProtocolFact`.
- **Fields** stay the standard `Textarea size="sm"` with the ADR 0025 boundary; no height, border or ring class.
- **`components/protocol/` is a settings surface** for `check_ui_primitives.py`: no `ui/card`, no `ui/alert`, no literal with an all-sides border and a radius. Columns are divided by a hairline on one side.
- **Colour is never the only cue.** The PICO colours appear in the letter chip of `ElementLabel` and nowhere else, always beside the element's name. Include and Exclude are always worded.
- **Phone (ADR 0026):** the page never scrolls sideways; only the board's own pane does. Targets are 44px on a coarse pointer.
- **Copy** goes through `frontend/lib/copy/`, quoted literal keys only, English only. Never the word "approved".
- **React Compiler:** no `try/finally`, no `throw` inside `try`, no ref read during render, no `setState` directly in an effect.
- **Nothing unused ships.** A symbol may wait for its consumer until Task 6; from then on `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints` and `python3 scripts/fitness/check_copy_keys.py` have zero new findings.
- Before each commit: `npm run typecheck && npm run lint`. No model name in code, commit or PR. Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Known local-only failing tests are listed in the document slice's ledger, `.superpowers/sdd/2026-12-22-planning-protocol-document/progress.md`, and in that of `versions`.

## Review Focus

1. **A criterion was moved, a colleague changed the destination list, and the user takes "Load latest"** → the criterion is back where it is stored, not gone. Test: Task 4.
2. **Two lists hold the same criterion, the user drags one onto the other, and a colleague removes the other copy** → the criterion is still in the list it started from. Test: Task 4.
3. **Text typed in an open add row when the view changes without a blur** (browser Back) → it is in the list. Test: Task 5.
4. **A drag starts while the cursor is in the criterion being dragged** → what is typed next goes to that criterion in its new column, never to the neighbour that took its row. The same holds for a cursor in another criterion of the list. Test: Task 6.
5. **"5 left" is pressed on the board and the missing field is not a criterion** → the document opens at that field, once: a reload does not jump there again. Test: Task 5.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| B1 | There is no move between Include and Exclude, by any input. To flip a criterion, remove it and add it on the other side | Spec 6.6, its anti-goal "a criterion whose meaning flips by accident", and the `board` row of section 9. The approved spec wins over the first brief for this plan | One menu group and its own wording |
| B2 | The drop target is the whole column; the side comes from the criterion | The flip becomes impossible instead of being refused | Low |
| B3 | Drag uses `@dnd-kit/core`, already in `package.json` and used by four components. No new dependency | Native HTML drag has no touch and poor control; dnd-kit costs nothing more here | None |
| B4 | Drag is for a mouse or pen only (`MouseSensor`). The grip is hidden on a coarse pointer and is not a tab stop. **Move to…** serves keyboard and touch | The spec says so. On a phone the board scrolls both ways, so a drag would fight the scroll; the template grid already leaves the keyboard to a menu | Adding `TouchSensor` is one line and a visible grip |
| B5 | **Move to…** is a visible text button on every editable criterion, on every device | The non-drag way is always there and needs no discovery | One footer row of height per criterion |
| B6 | A moved criterion goes to the end of the destination, unless the stored protocol has it in that list: then it returns to its stored place | Moving something back leaves no edit behind, so Save and the leave guard go quiet | Low: one helper |
| B7 | A criterion is not moved to a list that already holds the same text (trimmed). Nothing changes; a toast says "“Stroke” is already in Outcomes: Include. Nothing was moved.". The user removes the copy they do not want | Merging the two cannot be made safe. It would leave one edit, the removal from the source; the destination equals the base, so `editsOf` does not send it, and if it were sent the server's `_merge` skips a value equal to the base (`protocol_page_service.py`, "the caller did not change it"). A colleague removing the other copy would then clash with nothing and the criterion would be in no list | One extra click for a duplicate |
| B8 | `removesExclusion` does not change. A moved exclusion keeps its wording, so past decisions keep their reason and no notice shows; a moved and reworded one does show it | The rule compares all exclusion lists as one set and is already tested for a move | None |
| B9 | A move edits two fields. Each is saved, merged and clashes on its own, as any two edits. Taking "Load latest" for the source leaves the criterion in both columns, in plain sight; the page does not remove it from the colleague's list | Removing it there would overwrite a text just loaded. The clash notice shows both texts before the choice | The user removes one copy |
| B10 | One rule is added to `ledger.ts`: when "Load latest" gives up a list, a criterion that only that list held goes back to the same-side field where it is still stored and from which my edit removed it | Otherwise the save that follows deletes it from both. The rule derives from the values, so it needs no record of moves | One pure function to take out |
| B11 | A criterion moved AND reworded, whose destination is then given up, is not brought back | Its old text cannot be told from a deliberate removal. The save summary lists it under Removed, and versions keep it | One more visible removal to notice |
| B12 | Four colour tokens, one value per theme each, used as the chip's letter and at 10% as its fill. The board's column head is the same `ElementLabel`. Version lists, the save summary and the AI preview stay plain text | Spec: the colour marks the label only. Lists of changes already use tint for added and removed | Restyle |
| B13 | The description is read on the board and edited in the document | The board is about criteria, as in the prototype; seven growing text boxes would push them off the screen. An AI-written one keeps its "AI draft" mark | Swap one paragraph for `ProtocolField` |
| B14 | All seven columns are at least 16rem wide, so the pane scrolls sideways on a desktop too when they do not fit | Narrower columns break words; stacking them loses the comparison | Restyle |
| B15 | While the protocol is empty, a manager sees the start box in both views. A member who is not a manager sees empty, read-only columns | "The protocol is empty" has one rule and one screen. "Fill it in myself" opens the document (spec 6.2), also from the board's address: `ProtocolBody` already sends focus to the review question through `useGoToField` | Low |
| B16 | The rail's board entry has no shortcut | The spec keeps `G P` for Protocol and names no other | One letter |
| B17 | The pills read "Document" and "Board"; the rail entry reads "Criteria board" | Prototype and spec 6.1 | Copy |
| B18 | General criteria are named "General criteria: Include" in every list of changes; today they read only "Include" | A move into or out of General would be listed as "Include", with no owner | Two test expectations |
| B19 | A drag moves the same state as the menu: the same sentence in the live region. Focus stays with what had it: outside the lists nothing changes; a criterion that had the cursor keeps it, also when its row number changed or it is the one dragged | A press on the grip must not take focus (`preventDefault` after dnd-kit has seen the press). Rows are keyed by index, so a cursor left alone would end up in the neighbour's text | One condition |
| B20 | Below 34rem of bar, on Protocol only, the section crumb folds to `sr-only` and the view menu names the page ("Document", "Board"). The menu's button becomes `size="xs"` | House rule: when room runs out the view name wins. The crumb is a stub at 360px already ("Prot…", 49 of 61px) and gets 0px once the menu is there | Restyle |
| B21 | Below 25rem of bar (400px) the missing total is the first item of "More actions", and "Nothing missing" is drawn from 30rem. This amends spec 6.9, "Save and the missing total stay": Save stays | Measured, see Task 3: at 360px the bar is 28px short with both the view menu and the total. Dropping the name alone is not enough | One more tap to the first missing field on a small phone; the document's outline still shows it per section |
| B22 | The 4,000-character warning stands above the columns, from the same component as in the document | Spec 6.9 lists it for "Document, board"; the text the AI gets is the server's, as last saved | Move one line |
| B23 | The group label "Planning & Protocol" loses its icon and becomes small muted text in sentence case; its children hang on a hairline | With an icon and the size and weight of an item it reads as something to click | Restyle |
| B24 | Sidebar text drops its opacity modifiers instead of getting a new token | `--muted-foreground` at full strength is 4.9:1 or more on every sidebar surface in both themes; at 80%, 70% and 50% it is 3.4, 2.8 and 2.0 in light | None |
| B25 | Replaced. `connect` owns the widths of its button and of Versions beside it; this slice leaves Versions at 68rem and only measures the bar without Connect | One owner for the bar's folds | None |

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `frontend/index.css`, `frontend/test/tokens.contrast.test.ts` | four PICO tokens per theme; the gate, extended to the sidebar | 1, 2 |
| `frontend/components/protocol/ElementLabel.tsx` | the coloured chip | 1 |
| `frontend/components/layout/{SidebarNavNest,SidebarNavItem,SidebarSection,SidebarHeader,UserMenu,MobileSidebar}.tsx`, `frontend/components/ui/{kbd-badge,resizable-panel}.tsx` | readable sidebar text, a label that reads as one, a real `aria-controls` target | 2 |
| `frontend/components/layout/sectionViews.ts` | the `protocol` views; `viewFromUrl` | 3 |
| `frontend/components/layout/{sidebarConfig.ts,ProjectSidebar.tsx,MobileSidebar.tsx}` | the rail entry and which child is active | 2, 3 |
| `frontend/components/navigation/{SectionViewSwitcher,Breadcrumb}.tsx`, `frontend/lib/copy/{navigation,layout,index}.ts` | the two pills, their names, what folds on a phone | 3 |
| `frontend/components/protocol/ProtocolHeaderActions.tsx` (shared, see Global Constraints) | where the missing total is drawn | 3 |
| `frontend/lib/copy/protocolBoard.ts` (new) | the board's copy | 3, 5 |
| `frontend/lib/protocol/criteria.ts` (new) | pure: columns, `placeBack`, `moveCriterion` | 4 |
| `frontend/hooks/protocol/applyMove.ts` (new) | writes a move to the form | 4 |
| `frontend/lib/protocol/{ledger,fields}.ts` | the rule of B10; one name for a list and its owner | 4 |
| `frontend/components/protocol/ProtocolSection.tsx`, `frontend/lib/protocol/prosperoMarkdown.ts` | read the columns instead of grouping again | 4 |
| `frontend/components/protocol/CriteriaField.tsx` | the same lists, also laid out for a column | 4, 5, 6 |
| `frontend/components/protocol/ProtocolBoard.tsx` (new) | columns, focus and announcement after a move | 5, 6 |
| `frontend/components/protocol/MoveMenu.tsx` (new) | **Move to…** | 5 |
| `frontend/components/protocol/AiContextPreview.tsx` | also exports the limit warning | 5 |
| `frontend/components/protocol/ProtocolBody.tsx`, `frontend/hooks/protocol/useGoToField.ts` | which view is shown; reaching a field of the other view | 5 |
| `frontend/components/protocol/boardDrag.tsx` (new) | dnd-kit plumbing | 6 |
| `frontend/e2e/flows/protocol-board.ui.e2e.ts` (new), `frontend/e2e/flows/protocol.ui.e2e.ts`, `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/design-system/sidebar-and-panels.md`, the design of 2026-12-22 | in the browser; docs | 7 |

**Follow-up, for after `connect` merges:** `components/reporting/ReportingTab.tsx:25-27` holds the same reading of a view from the URL. Replace it with `viewFromUrl(getSectionViews('prisma'), searchParams)`; one line, no behaviour change. This slice may not edit that folder.

---

### Task 1: PICO colours

**Files:**
- Modify: `frontend/index.css`, `frontend/components/protocol/ElementLabel.tsx`
- Test: `frontend/test/tokens.contrast.test.ts`, new `frontend/components/protocol/__tests__/ElementLabel.test.tsx`

**Interfaces:**
- Consumes: `ElementLabel({slot?, label, htmlFor?})`, unchanged.
- Produces: tokens `--pico-population`, `--pico-index`, `--pico-comparator`, `--pico-outcomes`; utilities `text-pico-*`, `bg-pico-*/10`.

Exact values (HSL triples, the format of the file). Contrast is the letter on its own 10% fill, measured with the formula of the gate:

| Token | Light | on page / on `--muted` | Dark | on page / card / popover / `--muted` |
|---|---|---|---|---|
| `--pico-population` (indigo) | `231 59% 48%` | 6.3 / 5.8 | `229 100% 81%` | 7.7 / 7.3 / 6.8 / 6.1 |
| `--pico-index` (teal) | `175 82% 24%` | 5.2 / 4.8 | `174 58% 60%` | 8.9 / 8.4 / 7.8 / 7.0 |
| `--pico-comparator` (magenta) | `317 62% 39%` | 5.8 / 5.3 | `318 77% 78%` | 8.1 / 7.6 / 7.1 / 6.4 |
| `--pico-outcomes` (olive) | `58 82% 22%` | 5.4 / 5.0 | `58 56% 61%` | 9.7 / 9.2 / 8.5 / 7.6 |

`--muted` counts because a highlighted menu item is painted with it.

- [ ] **Step 1: Write the failing tests**

```ts
// tokens.contrast.test.ts, inside describe.each(themes)
const PICO = ['population', 'index', 'comparator', 'outcomes'] as const;
it.each(PICO)('the %s chip letter is >= 4.5:1 on its own 10%% fill, on every surface it is drawn on', (element) => {
  const ink = t[`pico-${element}`];
  for (const surface of ['background', 'card', 'popover', 'muted']) {
    expect(ratio(ink, tint(ink, t[surface], 0.1)), surface).toBeGreaterThanOrEqual(4.5);
  }
});

// ElementLabel.test.tsx
it.each([
  ['population', 'P', 'pico-population'], ['index_models', 'I', 'pico-index'],
  ['comparator_models', 'C', 'pico-comparator'], ['outcomes', 'O', 'pico-outcomes'],
])('%s has its colour in the chip and its name in plain text', ...)
  // the aria-hidden chip has text-<token> and bg-<token>/10; the name element has text-foreground and no pico class
it.each([['timing', 'T'], ['setting_and_intended_use', 'S']])('%s stays grey', ...)   // bg-muted text-foreground, no pico class
it('a block that is not an element has no letter', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/test/tokens.contrast.test.ts frontend/components/protocol/__tests__/ElementLabel.test.tsx`. Expected: the PICO cases FAIL (undefined token, missing class).
- [ ] **Step 3: Implement.** Put the tokens after the reviewer palette in `:root` and in `.dark`, and `--color-pico-*: hsl(var(--pico-*))` in `@theme inline` after the reviewer lines. One comment says where they may be used (the letter chip, beside the name) and that the hues stay off success, destructive, warning, info and AI. In `ElementLabel`, one `Record<SlotKey, string>` of literal classes; timing and setting keep `bg-muted text-foreground`. Its header comment stops saying "neutral chip".
- [ ] **Step 4: Run** the same command and `npx vitest run frontend/components/protocol`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): a quiet colour for each PICO element, in its letter chip only`

---

### Task 2: A sidebar that can be read

**Files:**
- Modify: `frontend/components/layout/{SidebarNavNest.tsx,SidebarNavItem.tsx,SidebarSection.tsx,SidebarHeader.tsx,UserMenu.tsx,MobileSidebar.tsx,ProjectSidebar.tsx,sidebarConfig.ts}`, `frontend/components/ui/{kbd-badge.tsx,resizable-panel.tsx}`
- Test: `frontend/test/tokens.contrast.test.ts`, `frontend/components/layout/ProjectSidebar.test.tsx`, `frontend/components/ui/resizable-panel.test.tsx`

**Interfaces:**
- Produces: `SidebarNavNest({label, children})`: `icon` and `rowClassName` go. `SidebarNavNestConfig` and the derived nest entry lose `icon`.

Measured, `--muted-foreground` (light / dark):

| On | 100% | 80% (items today) | 70% (key hints) | 50% (section titles, chevrons) |
|---|---|---|---|---|
| `--sidebar-background` | 5.2 / 8.7 | 3.5 / 5.8 | 2.9 / 4.7 | 2.0 / 2.9 |
| hover, `muted/50` over it | 5.0 / 7.9 | 3.4 / 5.5 | 2.8 / 4.5 | 2.0 / 2.9 |
| key hint on a hovered row | 5.0 / 7.4 | 3.4 / 5.2 | 2.8 / 4.3 | 2.0 / 2.9 |
| the drawer, `--background` | 5.4 / 8.2 | 3.6 / 5.6 | 2.9 / 4.6 | 2.1 / 2.9 |

- [ ] **Step 1: Write the failing tests**

```ts
// tokens.contrast.test.ts, inside describe.each(themes); green at once: it pins the token the fix relies on
it('muted-foreground is >= 4.5:1 on the sidebar, on a hovered row and on a key hint over it', ...)
  // surfaces: sidebar-background; tint(muted, sidebar, .5); tint(muted, tint(muted, sidebar, .5), .4)
// tokens.contrast.test.ts, at the end; the red one
it.each(['layout/SidebarNavNest', 'layout/SidebarNavItem', 'layout/SidebarSection', 'layout/SidebarHeader', 'layout/UserMenu',
  'layout/ProjectSidebar', 'layout/MobileSidebar', 'ui/kbd-badge'])('%s paints no faded muted text', ...)
  // the source of frontend/components/<file>.tsx does not match /text-muted-foreground\/\d/

// ProjectSidebar.test.tsx
it('the group label is text, not an item: no icon and none of an item\'s classes', ...)
  // inside the group's label row there is no svg; its text has text-[11px], not text-[13px]
it('the resize handle controls an element that exists', ...)
  // getByRole('separator') -> document.getElementById(its aria-controls) is the <aside>

// resizable-panel.test.tsx
it('the handle points at the panel it resizes', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/test/tokens.contrast.test.ts frontend/components/layout frontend/components/ui/resizable-panel.test.tsx`. Expected: FAIL for the source check in six files (`ProjectSidebar` and `MobileSidebar` are clean already), the icon, and both `aria-controls` cases.
- [ ] **Step 3: Implement.**
  - Every `text-muted-foreground/NN` in those files becomes `text-muted-foreground`. An active item stays apart by its fill, weight and `text-foreground`. No token changes.
  - `ResizablePanel` puts its `id` on the `<aside>`: `aria-controls` then points at the panel, for the sidebar and for any later panel. It is unmounted while collapsed, and so is the handle.
  - Group label: a row `px-2.5 pt-2 pb-1` with `text-[11px] font-medium text-muted-foreground select-none`, sentence case, no icon. The section titles above it are uppercase, so the two levels stay apart. Children: `ml-3 border-l border-border/40 pl-1.5`. Rail and drawer share it; the drawer's rows keep their own 44px. Remove `NotebookPen`, `icon` and `rowClassName`.
- [ ] **Step 4: Run** the same command and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(shell): readable sidebar text, a group label that is not an item, a resize handle with a target`

---

### Task 3: The view, its rail entry, the two pills and the room for them

**Files:**
- Create: `frontend/lib/copy/protocolBoard.ts`
- Modify: `frontend/components/layout/{sectionViews.ts,sidebarConfig.ts,ProjectSidebar.tsx,MobileSidebar.tsx}`, `frontend/components/navigation/{SectionViewSwitcher,Breadcrumb}.tsx`, `frontend/lib/copy/{index,layout,navigation}.ts`, `frontend/components/protocol/ProtocolHeaderActions.tsx` (Step 6 only)
- Test: `frontend/components/layout/{sidebarConfig.test.ts,ProjectSidebar.test.tsx}`, `frontend/components/navigation/{SectionViewSwitcher,Breadcrumb}.test.tsx`, `frontend/components/protocol/__tests__/ProtocolPage.test.tsx`, new `frontend/components/layout/__tests__/sectionViews.protocol.test.ts`

**Interfaces:**
- Produces:

```ts
// sectionViews.ts
protocol: [
  {value: 'document', label: t('protocolBoard', 'viewDocument'), urlParam: 'protocolTab', isDefault: true},
  {value: 'board', label: t('protocolBoard', 'viewBoard'), urlParam: 'protocolTab'},
]
/** The view the URL names; the default when it names none or an unknown one. `views` is not empty. */
export function viewFromUrl(views: SectionView[], params: URLSearchParams): SectionView

// sidebarConfig.ts
/** A nested child that opens one view of a section. It is no section: not routable, no shortcut. */
interface SidebarNavViewItem { id: 'protocol-board'; label: string; icon: LucideIcon; viewOf: SidebarTabId; view: string }
// SidebarNavNestConfig.items: Array<SidebarNavItem | SidebarNavViewItem>
// sidebarItems keeps only SidebarNavItem: the G shortcuts and resolveProjectSection read it
export function deriveSidebarNav(args: {projectId: string | null; activeTab: string; pathname: string; search: string}): SidebarNavGroup[]
```

**The bar on a phone.** Measured in Chromium with touch, unsaved edits on screen, on a test page that repeats the bar's markup with the app's own components and CSS; Task 7 measures the real page. "Free" is the space between the menu button and the view menu; it must be 6px or more. View menu at `size="xs"`, 110px for "Document".

| Bar | name + total, today | view menu + total | view menu, total in "More actions" |
|---|---|---|---|
| 320px | name gets 9 of 61px | 28px overlap, 12px past the edge | free 6 |
| 360px | name gets 49 of 61px | 28px overlap | free 46 |
| 375px | name whole | 13px overlap | free 61 |
| 400px | name whole | free 12 | free 86 |
| 414px | name whole | free 26 | free 100 |

"Nothing missing" is 67px wider than "21 left": it fits from 480px (free 26). On a desktop the pills are 152px and nothing collides from 544px up with today's actions.

- [ ] **Step 1: Write the failing tests**

```ts
// sidebarConfig.test.ts (every existing call gains search: '')
it('nests Protocol and Criteria board under Planning & Protocol, open', ...)
  // replaces "…with nothing else listed". children ids ['protocol', 'protocol-board'];
  // paths '/projects/p1?tab=protocol' and '/projects/p1?tab=protocol&protocolTab=board'; the board has no shortcut
it.each([
  ['', 'protocol'], ['?tab=protocol', 'protocol'], ['?tab=protocol&protocolTab=document', 'protocol'],
  ['?tab=protocol&protocolTab=nonsense', 'protocol'], ['?tab=protocol&protocolTab=board', 'protocol-board'],
])('with %s the one active entry is %s', ...)              // activeTab 'protocol'; exactly one active in the whole rail
it('a leftover protocolTab marks nothing on another section', ...)
  // activeTab 'articles', search '?tab=articles&protocolTab=board' -> only 'articles'
it('the board is not a section of its own', ...)           // sidebarItems ids unchanged and in order
// adjust: "yields the project sections" expects sidebarItems.length + 1 entries;
// "keeps every project item on the G prefix" excludes 'protocol-board'

// sectionViews.protocol.test.ts
it('offers Document, the default, and Board', ...)         // labels exactly 'Document', 'Board'
it('reads an unknown or missing view as the default', ...)

// ProjectSidebar.test.tsx
it('the board entry opens the board and is the current one there', ...)
  // at ?tab=protocol: click 'navCriteriaBoard' -> URL has protocolTab=board; that button has aria-current="page", 'navProtocol' has none

// SectionViewSwitcher.test.tsx
it('switches the Protocol tab between Document and Board and keeps the rest of the address', ...)
  // ?tab=protocol&section=methods; tabs [viewDocument, viewBoard]; click viewBoard -> protocolTab=board and section=methods;
  // the tablist is named 'viewsProtocolAria'

// Breadcrumb.test.tsx
it('on Protocol the section crumb folds to sr-only on a compact bar, where the view menu names the page', ...)
  // the crumb has 'sr-only' and '@[34rem]/headerbar:not-sr-only'; it is still in the accessibility tree
it('on a section without that rule the crumb stays', ...)          // ?tab=extraction, as today
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/layout frontend/components/navigation`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.** An entry built from a tab item is active when its tab is active and no view child of that tab is; a view child when `viewFromUrl` gives its view. The path takes its parameter name from the registry. `ProjectSidebar` and `MobileSidebar` pass `search` from the `useLocation()` they already call. `SectionViewSwitcher` replaces its own reading of the URL with `viewFromUrl`; its collapsed trigger becomes `size="xs"`, for every section. `Breadcrumb` folds the section crumb the way it already folds the project crumb, for `protocol` only. Icon: `SquareKanban`. Copy: `layout.navCriteriaBoard: 'Criteria board'`; `navigation.viewsProtocolAria: 'Protocol views'`; `protocolBoard.viewDocument: 'Document'`, `viewBoard: 'Board'`; register `protocolBoard` in `lib/copy/index.ts` (one import, one entry).
- [ ] **Step 4: Run** the same command, `npx vitest run frontend/test frontend/lib/projectSection.test.ts`, `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shell): the criteria board in the rail and as a view of Protocol`
- [ ] **Step 6: Move the total, in its own commit.** First the tests, in `ProtocolPage.test.tsx`:

```tsx
it('offers what is missing in More actions when the bar has folded the total away, and goes there', ...)
  // getComputedStyle display none for the total, as in "Versions is offered once"; open the menu: first item '5 left';
  // choosing it puts focus on the first missing field, not back on the menu button
it('does not offer the total twice when the bar draws it', ...)
it('offers no item when nothing is missing', ...)
```

  Then `ProtocolHeaderActions`: the total gets `id="protocol-missing-total"` and `hidden @[25rem]/headerbar:inline-flex`; "Nothing missing" gets `hidden @[30rem]/headerbar:inline`. The menu measures the total when it opens exactly as it measures Versions, with `isShown`, and lists it first when folded. Choosing it prevents the menu's return of focus. Correct the comment on widths: with the pills, Versions keeps 30px at 68rem, and one more labelled button fits from 88rem.
  Run `npx vitest run frontend/components/protocol frontend/components/navigation`. Commit `feat(protocol): on a small phone what is missing sits in More actions`

---

### Task 4: What a move does to two fields

**Files:**
- Create: `frontend/lib/protocol/criteria.ts`, `frontend/lib/protocol/criteria.test.ts`, `frontend/hooks/protocol/applyMove.ts`, `frontend/test/hooks/useProtocolDocument.moves.test.tsx`
- Modify: `frontend/lib/protocol/{ledger.ts,ledger.test.ts,fields.ts,fields.test.ts,prosperoMarkdown.ts}`, `frontend/components/protocol/{CriteriaField,ProtocolSection}.tsx`, `frontend/components/protocol/__tests__/VersionsDialog.test.tsx` (its general criteria line now reads "General criteria: Exclude")

**Interfaces:**
- Consumes: `readValue`, `sameValue`, `PROTOCOL_FIELDS`, `fieldLabel`, `carry` (private, in `ledger.ts`), `setup` of `test/helpers/protocolHook.tsx`.
- Produces:

```ts
// criteria.ts, pure
export type ColumnId = SlotKey | 'general';
export interface CriteriaColumn {
  id: ColumnId; slot?: SlotKey; description?: ProtocolFieldKey; inclusion: ProtocolFieldKey; exclusion: ProtocolFieldKey;
}
/** In page order: the six PICOTS elements, then the general criteria. Derived from PROTOCOL_FIELDS; the only grouping there is. */
export const CRITERIA_COLUMNS: readonly CriteriaColumn[];
/** The column a description, Include or Exclude field belongs to. */
export function columnOf(key: ProtocolFieldKey): CriteriaColumn | undefined;
/** `list` with `text` in the place `stored` gives it: after its nearest stored neighbour before it, else before the nearest after it, else last. */
export function placeBack(list: string[], text: string, stored: string[]): string[];
export interface CriterionMove {
  text: string; from: ProtocolFieldKey; to: ProtocolFieldKey;
  source: string[]; target: string[];
  /** Where the criterion is in `target`. */
  index: number;
}
/** `already`: that list holds the same text, so nothing moves (B7). */
export type MoveResult = CriterionMove | {already: ProtocolFieldKey; text: string};
/** Null for the same column, a blank row or an index that is gone. The side is that of `from`. */
export function moveCriterion(values: ProtocolDocument, stored: ProtocolDocument, from: ProtocolFieldKey, index: number, to: ColumnId): MoveResult | null;

// fields.ts
/** Whose list it is: the element's server label, or "General criteria". */
export function ownerLabel(key: ProtocolFieldKey, labels: Record<string, string>): string;
// fieldLabel(key, labels) builds "<owner>: Include" from it: the one name of a list, everywhere

// hooks/protocol/applyMove.ts
export function applyMove(doc: ProtocolDocumentApi, from: ProtocolFieldKey, index: number, to: ColumnId): MoveResult | null;
```

- [ ] **Step 1: Write the failing tests**

```ts
// criteria.test.ts
it('has seven columns in the order of the spec and every criteria field exactly once', ...)
  // the set of inclusion and exclusion keys equals the keys whose control is 'criteria'
it('moves to the end of the same side of another element', ...)
  // pop.inclusion ['Adults','Stroke'], outcomes.inclusion ['AUROC']; (pop.inclusion, 1, 'outcomes')
  // -> source ['Adults'], target ['AUROC','Stroke'], to 'picots.outcomes.inclusion', index 1
it('never changes side: every criteria field to every column', ...)
  // over all 14 x 7: null for the own column, else `to` ends in the same last segment as `from`
it('moving back leaves the lists as they were stored', ...)
  // stored ['A','B','C']; B to outcomes and back -> ['A','B','C'] (also for A and for C)
it('moves nothing when the destination already holds the text', ...)
  // target ['AUROC',' Stroke '] -> {already: 'picots.outcomes.inclusion', text: 'Stroke'}
it('does not move a blank row, to its own column, or a row that is gone', ...)

// fields.test.ts: fieldLabel('eligibility_criteria.exclusion', labels) is now 'General criteria: Exclude'
// ProtocolDocument.test.tsx and prosperoMarkdown.test.ts stay as they are: they prove that the regrouping changed nothing

// ledger.test.ts: rebase with a waiting clash on outcomes.inclusion
it('brings a moved criterion home when its new list is given up', ...)
  // read pop ['Adults','Stroke'] outcomes ['AUROC']; mine pop ['Adults'] outcomes ['AUROC','Stroke'];
  // theirs outcomes ['AUROC','Calibration'] -> pop ['Adults','Stroke'], outcomes theirs; editsIn(...) is {}
it('leaves the other edits of the list it came from', ...)    // mine pop ['Adults','Aged 18'] -> ['Adults','Stroke','Aged 18'], one edit
it('does not bring back what another list of that side still holds', ...)
it('does not cross sides', ...)
  // 'Stroke' stored in pop.exclusion and removed there by me; it was in my outcomes.inclusion: it stays removed
it('does not bring back a criterion nobody stores any more', ...)   // theirs also removed it from pop

// useProtocolDocument.moves.test.tsx: `setup` and its fake server, applyMove inside act
it('a move is two edits of one save, and one PATCH carries both lists', ...)
it('moving it back leaves nothing to save', ...)                       // dirty is false
it('a colleague changing another field merges with the move', ...)
it('destination changed by a colleague: Load latest keeps the criterion where it was', ...)
it('source changed by a colleague: Load latest shows it in both, and loses neither', ...)
it('both changed: one refusal names both; Load latest takes both, Keep mine keeps both', ...)
  // clashKeys has the two keys; after keepMine the last PATCH has two entries in `keep`
it('a criterion two lists hold survives a colleague removing the other copy', ...)
  // both store 'Stroke'; applyMove(pop -> outcomes) answers `already` and dirty stays false; I edit the title; the colleague saves
  // outcomes without 'Stroke'; I save: the server still stores 'Stroke' in population, and there was no refusal to answer
it('a move and a colleague making the same move end in one copy, with no question', ...)
it('a moved exclusion is no removed exclusion; a moved and reworded one is', ...)   // removesExclusion(read, form values)
it('a move into a full list says so on that list at once', ...)        // 50 items; form error on `to` is the "50" item limit; the text is there
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/test/hooks/useProtocolDocument.moves.test.tsx`. Expected: FAIL, no module `criteria`; the ledger case "brings a moved criterion home" fails with `['Adults']`.
- [ ] **Step 3: Implement.**
  - `applyMove` computes from `doc.form.getValues()` and `doc.ledger.read.document`, then calls `doc.form.setValue` for the destination first and the source second, both with `{shouldValidate: true, shouldTouch: true}`. For `already` it writes nothing.
  - Ledger: in `carry`, remember the keys whose list was given up (the `waiting` branch that takes theirs). After the loop, for each of them that is a criteria field and each item of mine that theirs lacks: if a surviving edit of another criteria field of the same side lacks it while `read` stores it there, and no list of that side holds it in the resulting values, put it back with `placeBack`. If that edit now equals what is stored, drop it with its clash. Compare trimmed texts. Say in the file's header comment why the rule exists.
  - Names: `CriteriaField` drops `ownerOf`; a list is `fieldLabel(fieldKey, labels)` and its owner `ownerLabel(...)`.
  - Grouping: `ProtocolSection` drops `GENERAL` and the lookup by position (`lists[0]`, `lists[1]`): a block that `columnOf` knows takes its description, Include and Exclude keys from the column. `prosperoMarkdown` takes its slots from `CRITERIA_COLUMNS`.
- [ ] **Step 4: Run** the same command, then `FUZZ_SEEDS=5000 npx vitest run frontend/lib/protocol/ledger.fuzz.test.ts` and `npx vitest run frontend/components/protocol && npm run typecheck`. Expected: PASS; the existing fuzz is untouched and green.
- [ ] **Step 5: Commit** `feat(protocol): moving a criterion between elements, safe through a clash`

---

### Task 5: The board

**Files:**
- Create: `frontend/components/protocol/ProtocolBoard.tsx`, `frontend/components/protocol/MoveMenu.tsx`, `frontend/components/protocol/__tests__/ProtocolBoard.test.tsx`
- Modify: `frontend/components/protocol/{CriteriaField,ProtocolBody,AiContextPreview}.tsx`, `frontend/hooks/protocol/useGoToField.ts`, `frontend/lib/copy/protocolBoard.ts`
- Test: also `frontend/components/protocol/__tests__/{ProtocolDocument,ProtocolPage}.test.tsx`

**Interfaces:**
- Consumes: `CRITERIA_COLUMNS`, `applyMove`, `MoveResult`, `ownerLabel`, `fieldLabel`, `isFieldKey`, `AiMark`, `viewFromUrl`, `getSectionViews`, `ElementLabel`, `useProtocolField`, `isStarting`, `useGoToField(): (key) => void`.
- Produces:

```tsx
<ProtocolBoard doc={ProtocolDocumentApi} />
<MoveMenu doc from={ProtocolFieldKey} index={number} name={string} onMove={(to: ColumnId) => boolean} />   // true when it moved
<AiLimitWarning preview={string | null} />       // exported by AiContextPreview.tsx, which draws it too: the rule and the text once
// CriteriaField.tsx: CriteriaPair gains one optional prop. With it, the pair is laid out for a column.
export interface CriterionAt { fieldKey: ProtocolFieldKey; index: number; text: string; name: string }
boardRow?: (at: CriterionAt, field: ReactNode) => ReactNode;
export const moveButtonId: (key: ProtocolFieldKey, index: number) => string;      // in MoveMenu.tsx
```

Copy (`protocolBoard`): `boardLabel` "Criteria by element"; `notDescribed` "Not described yet"; `moveTo` "Move to…"; `moveMenuInclude` "Move to, still under Include"; `moveMenuExclude` "Move to, still under Exclude"; `moved` "Moved “{{text}}” to {{label}}"; `alreadyThere` "“{{text}}” is already in {{label}}. Nothing was moved."; `{{label}}` is `fieldLabel(to, labels)`. An empty read-only list says the shipped `protocol.notSpecified`.

- [ ] **Step 1: Write the failing tests.** `ProtocolBoard.test.tsx` mounts `ProtocolBody` over the real hook and `createProtocolServer` inside a `MemoryRouter`, with a location probe, as `ProtocolDocument.test.tsx` does its harness.

```tsx
it('shows seven named columns, each with Include and Exclude, over the values of the document', ...)
  // headings in order: Population, Index models, Comparators, Outcomes, Timing, Setting, General criteria
it('names the columns after the review type, as the server labels them', ...)
it('shows the description, or that there is none', ...)
it('marks a description an AI wrote, until a person changes it', ...)    // ai_fields holds picots.population.description: 'AI draft' in that column, beside the text
it('warns when the text for the AI is at its limit, and only then', ...)
  // read.preview of 4,000 characters: role="alert" with 'Only the first 4,000 characters reach the AI.'; 3,999 or null: none
it('the warning follows a save made on the board', ...)                  // the PATCH answer carries the longer preview
it('adds, edits and removes a criterion as the document does', ...)
it('an edit made on the board is in the document, and the other way round, with no request in between', ...)
  // edit, click the other pill, same text; requests is unchanged
it('text in an open add row survives a change of view without a blur', ...)
  // type in the row, then navigate(-1) through the router: the other view lists it
it('Move to… lists the other six elements and says the side does not change', ...)
  // role="menu"; six menuitems without the own column; no item named Include or Exclude
it('moves by keyboard alone, says so and puts the focus on the moved criterion', ...)
  // focus 'Move to… Population: Include 2', Enter, ArrowDown, Enter; the live region reads 'Moved “Stroke” to Index models: Include';
  // document.activeElement is that criterion's own Move to… button in its new column
it('an exclusion moves to an exclusion list', ...)
it('says so, in sight, when the destination already has the criterion, and moves nothing', ...)
  // toast.info with 'is already in Outcomes: Include'; both lists unchanged; focus is back on Move to…
it('a blank row cannot be moved', ...)                          // its button is disabled
it('a member who is not a manager reads the board and changes nothing', ...)
  // text boxes are readOnly; no Move to…, Add or Remove; an empty list reads 'Not specified'
it('the pane can be scrolled by keyboard and is named', ...)    // role="region", tabindex 0, 'Criteria by element'
it('typing in one criterion does not render the other columns', ...)   // Profiler per column, as the document test counts sections

// ProtocolDocument.test.tsx: the document's own layout is unchanged (existing cases stay as they are)
// ProtocolPage.test.tsx
it('changing view with unsaved edits does not ask, from the pills or the rail; leaving the tab does', ...)
it('the missing total opens the document at the field when the board does not show it', ...)
  // ?tab=protocol&protocolTab=board&section=methods, a missing title: the URL loses protocolTab and section; the title has focus; location.state is null again
it('a field behind More details is reached from the board too', ...)
it('ignores a field name in the history that is no field of the page', ...)   // state {goToField: 'nope'} and {goToField: 7}: nothing moves, nothing throws
it('a refused criteria list is reached on the board itself', ...)      // 422 on outcomes.inclusion: the view stays board
it('an empty protocol opens on the start box at the board address, and Fill it in myself opens the document', ...)
it('a clash found on the board is asked about above it', ...)          // the alert names 'Outcomes: Include' and 'General criteria: Exclude'
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.**
  - **`ProtocolBody`** keeps its two branches and its request for the review question; the second branch draws the view of `viewFromUrl(getSectionViews('protocol'), searchParams)`. One new effect: if `location.state` holds a `goToField` that is a string and passes `isFieldKey`, replace the entry with `state: null` (raw `useNavigate`, same URL) and call `goTo` with it. Type it as `{goToField?: unknown} | null`. As the parent's effect it runs after the document's own `?section=` effect, and consuming it means that a reload does not jump again.
  - **`useGoToField`** today asks for the field to be revealed, then waits a few frames for it. Add the board: if the field is not on screen and the view is the board, replace the URL without `protocolTab` and `section`, with `state: {goToField: key}`, and stop; `ProtocolBody` finishes, and "More details" opens as it does today. If the field is on the board, use plain `focus()`, which scrolls the pane both ways; `scrollIntoPane` moves only up and down.
  - **`CriteriaPair` with `boardRow`:** each side is an `h3` with its word and its count of non-blank criteria, its rows without the leading word, each passed through `boardRow`, and its own add button under its own list. The element with `fieldId` that a reader's list and its "Not specified" carry stays. Without `boardRow` nothing changes.
  - **`CriteriaField`:** on unmount, text left in the add row is appended through `doc.form.setValue` on the current value (the field's own `onChange` may be gone). Reach the latest draft through a ref written in an effect; a blur that already committed leaves it empty.
  - **`ProtocolBoard`:** `AiLimitWarning` with `doc.ledger.read.preview` in a `px-4 pt-3` line, then a pane `min-h-0 flex-1 overflow-auto`, `role="region"`, `tabIndex={0}` with the standard focus ring, holding a grid `grid-flow-col auto-cols-[minmax(16rem,1fr)]`; below `42rem` of room, `auto-cols-[min(18rem,82%)]` with `snap-x snap-proximity`. Each column is a `section` labelled by an `h2` with `ElementLabel`, a hairline on its left except the first, and the description as muted text, whole, read with `useProtocolField`, with `AiMark` when `aiDraft`. One component per column, so that a keystroke stays in its column.
  - **After a move:** one handler, `move(from, index, to)`, returning whether it moved, for every way of moving, and one state, `{message, focusId}`, a new object each time. For `already` it calls `toast.info` and changes no state. `message` fills an `sr-only` `<p role="status" aria-live="polite">`; the explicit `aria-live` keeps it exposed while the menu closes. An effect on that state focuses the element `focusId` names, when there is one: for the menu, `moveButtonId(to, index)`. `MoveMenu` prevents Radix's own return of focus (`onCloseAutoFocus`) only when `onMove` answered true; Escape and `already` still return to the button.
  - **`MoveMenu`:** a ghost `sm` button, visible "Move to…", followed by the criterion's name in `sr-only`. A `DropdownMenuLabel` with the side's sentence, then one item per other column with `ElementLabel`.
- [ ] **Step 4: Run** the same command, `npm run typecheck && npm run lint`, `python3 scripts/fitness/check_ui_primitives.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): the criteria board, with Move to… for every criterion`

---

### Task 6: Drag a criterion to another column

**Files:**
- Create: `frontend/components/protocol/boardDrag.tsx`, `frontend/components/protocol/__tests__/boardDrag.test.tsx`
- Modify: `frontend/components/protocol/{ProtocolBoard,CriteriaField}.tsx`

**Interfaces:**
- Consumes: the board's `move` handler, `ColumnId`, `CriterionAt`, `moveButtonId`.
- Produces:

```tsx
interface CriterionDrag { fieldKey: ProtocolFieldKey; index: number; text: string }
/** Sensors, collision, silence and onDragEnd, for DndContext. */
export function useBoardDrag(onMove: (from: ProtocolFieldKey, index: number, to: ColumnId) => void);
<BoardDragContext onMove>                      // DndContext and the DragOverlay
<DropColumn id={ColumnId}>                     // the whole column is the target
<DragGrip at={CriterionAt} />                  // the only part that starts a drag
export const criterionId: (key: ProtocolFieldKey, index: number) => string;       // in CriteriaField.tsx
```

Read `components/extraction/template-config/gridDrag.tsx` first: same library, same reasons.

- [ ] **Step 1: Write the failing tests** (jsdom has no layout: the real gesture is Task 7)

```tsx
it('dropping on a column moves the criterion there', ...)          // renderHook; onDragEnd({active: {data}, over: {id: 'outcomes'}}) -> onMove('picots.population.inclusion', 1, 'outcomes')
it('dropping outside, or on its own column, moves nothing', ...)
it('uses the mouse sensor alone, after 6px', ...)                   // so a click stays a click and touch keeps scrolling
it('the grip is no tab stop and is hidden from the accessibility tree', ...)
it('no grip for a member who is not a manager, nor on a blank row', ...)
// ProtocolBoard with DndContext of @dnd-kit/core wrapped by vi.mock to hand the test its props; the drop is the real onDragEnd inside act
it('a drop says the same sentence as the menu', ...)                // role="status" reads 'Moved “Stroke” to Outcomes: Include'
it('a drop leaves the focus where it was', ...)                     // focus on Timing's add button before; the same element after
it('the cursor stays in its own criterion when a drop renumbers the rows', ...)
  // three in Population. Cursor in the first, which is dragged: it is then in that criterion in Outcomes.
  // Cursor in the third, the first is dragged: still in the same text, now number 2. The caret position is kept in both
it('a press on the grip does not move the focus', ...)              // mousedown is defaultPrevented, and the sensor still activates after 6px
it('dropping on a column that already has the text says so and moves nothing', ...)
it('dnd-kit announces nothing of its own', ...)                     // every announcement returns undefined; no "Draggable item" text in the document
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol/__tests__/boardDrag.test.tsx`. Expected: FAIL, no module.
- [ ] **Step 3: Implement.** `MouseSensor` with `activationConstraint: {distance: 6}`; `pointerWithin`; `accessibility: {container: document.body, restoreFocus: false, screenReaderInstructions: {draggable: ''}, announcements}` with all four returning `undefined`, because the board's own live region speaks for every kind of move. A droppable id is the `ColumnId`; the draggable's `data` is the `CriterionDrag`, its id `${fieldKey}#${index}`. `DragGrip` is an `aria-hidden` span with `GripVertical`, `cursor-grab`, `[@media(pointer:coarse)]:hidden`, and `listeners` without `attributes`. Its `onMouseDown` calls dnd-kit's listener first and `preventDefault` second: dnd-kit ignores an event already prevented. The column under the pointer gets `bg-muted/60`, unless it is the criterion's own. The overlay, portaled to `document.body`, shows the text on the tint of its side with its word, on a popover background; under `prefers-reduced-motion` it drops without animation. A drop calls the board's `move`, never `applyMove`.
  Focus: each criterion's text box gets `id={criterionId(fieldKey, index)}`, exported by `CriteriaField.tsx`. If one of them has the focus when the drop lands, `focusId` is where that same criterion is afterwards (the moved one: `to` and `index`; one below it in the source: one less; one at or below the place it enters in the destination: one more), and the board's state carries its selection too, which the same effect restores. Otherwise there is no `focusId`.
- [ ] **Step 4: Run** `npx vitest run frontend/components/protocol && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && npm run build`. Expected: PASS, zero new findings.
- [ ] **Step 5: Commit** `feat(protocol): drag a criterion to another element on the board`

---

### Task 7: In the browser, documented, every gate

**Files:**
- Create: `frontend/e2e/flows/protocol-board.ui.e2e.ts`
- Modify: `frontend/e2e/flows/protocol.ui.e2e.ts` (its phone case only), `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/design-system/sidebar-and-panels.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`

**Interfaces:** consumes the finished board. The file name puts the flow in the `local-ui` project. Take helpers from `_fixtures`, and the way of creating and deleting a project from `protocol.ui.e2e.ts` as merged. In that file the phone case at 360px expects the "N left" button in the bar: it now expects it as the first item of "More actions".

- [ ] **Step 1: Write the flow**

```ts
test('a criterion dragged to another element is saved there, on the same side', ...)
  // real mouse, in steps, dropped over the OTHER side's list of the target column: it lands in Exclude because it was an exclusion;
  // the live region says 'Moved …' and the focused element is the one focused before the drag;
  // the save summary shows it Removed from one and Added to the other, and no notice about decisions; reload: still there
test('the same by keyboard alone, with the focus following', ...)
  // from the rail entry: Tab to Move to…, choose, the focused button is in the new column and in view; Save; the version is listed
test('two windows: the destination changed meanwhile; Load latest loses nothing', ...)
  // A adds to Outcomes and saves; B had moved from Population to Outcomes; B: Save, Load latest; the criterion is in Population
test('one form: edits cross the two views and only leaving the tab asks', ...)
for (const width of [320, 360, 375, 414]) test(`the bar at ${width}px: every control whole, none over another, with unsaved edits`, ...)
  // touch; both views; each visible header button lies inside the bar and no two boxes intersect; no crumb stub is painted;
  // the total is in the bar at 414 and in the menu at 375 and below; the view menu reads Document, then Board
test('the bar at 544, 768, 1088 and 1440px holds pills, total, Versions and Save without overlap', ...)
test('the sidebar and the drawer: axe contrast is clean in light and dark, and the handle controls the panel', ...)
test('a phone: the board scrolls sideways, the page does not, and nothing is under 44px', ...)
  // {viewport: {width: 360, height: 740}, isMobile: true, hasTouch: true}: documentElement.scrollWidth <= innerWidth; the last column can be scrolled to; no grip; a tap on Move to… moves
test('read by a member who is not a manager', ...)
test('axe is clean in light and dark: board, open menu, empty board', ...)    // tags and waits as in protocol.ui.e2e.ts
```

- [ ] **Step 2: Run it against this worktree's servers.** Use the git-ignored `.env.e2e` and `backend/.env` the controller put in the worktree (there is no root `.env`), start backend and Vite from `$WT` on free ports, set `E2E_API_URL` and `E2E_FRONTEND_URL`, then `npx playwright test frontend/e2e/flows/protocol-board.ui.e2e.ts --project=local-ui`. First see one case fail on purpose: remove the ledger rule of Task 4 and the "two windows" case must report the criterion missing; put it back. If `connect` has merged, include its button in the bar cases, at 1408px too: below 88rem it belongs in the menu. Then run `protocol.ui.e2e.ts` and `projects.e2e.ts` as regression. Stop only the servers you started.
- [ ] **Step 3: Look at it.** Run the `design-review` skill on `?tab=protocol&protocolTab=board` at 1440 and 360, light and dark: filled, empty and read-only, a drag in progress, the open menu; and the document once, for its chips. Look at the rail and the drawer too. Compare with prototype B's Board, `/private/tmp/claude-502/s/112747547855/scratchpad/proto-lBoard.png` and `proto-mBoard.png`. Fix what breaks `frontend-ux`.
- [ ] **Step 4: Update the docs.** `frontend-ux`: in § 9 rule 11 add that the PICO colours belong to the letter chip of `ElementLabel` and to nothing else; one new rule: a drag always has a visible menu that does the same, and what a drop may not change is not a parameter of the move. `sidebar-and-panels.md`: a nested child may open a view of a section; then the section's own entry is active only while its default view shows. Also in that file: § 3, § 4 and § 5 lose the faded text classes, § 4 describes the group label of Task 2, and § 8 says the handle's `aria-controls` is the panel's own `id`. `frontend-ux` § 10 rule 5: on Protocol the section crumb folds too, because the view menu names the page. The design of 2026-12-22: § 6.9 last sentence becomes "On a phone the header folds Copy, Export, Versions and Connect into one menu; Save stays. The missing total stays too, and below 400px it is the first item of that menu."; under the title of § 4 add "This section describes the state before slice 1." Set `last_reviewed` in each.
- [ ] **Step 5: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build
npx knip --no-tag-hints && npx knip --production --no-tag-hints
bash scripts/fitness/run_all.sh && bash scripts/docs/check-frontmatter.sh
npx -y cspell@8.17.5 --config .github/cspell.json docs/superpowers/design-system/sidebar-and-panels.md
git diff --stat origin/dev...HEAD -- backend supabase frontend/types/api   # against the merge base; expected: empty
git status --short -- backend supabase frontend/types/api                  # expected: empty
```

  Expected: all green.
- [ ] **Step 6: Commit** `test(protocol): the criteria board in the browser; docs for its colours, rail and bar`

---

## Spec → tests

Files: `Crit` = `criteria.test.ts`, `Ledger` = `ledger.test.ts`, `Moves` = `useProtocolDocument.moves.test.tsx`, `Board` = `ProtocolBoard.test.tsx`, `Drag` = `boardDrag.test.tsx`, `Page` = `ProtocolPage.test.tsx`, `Rail` = `sidebarConfig.test.ts`, `E2E` = `protocol-board.ui.e2e.ts`.

| Must be shown | Test |
|---|---|
| Section 9: drag moves a criterion between elements | `Drag`: "dropping on a column moves the criterion there"; "a drop says the same sentence as the menu"; `E2E`: "a criterion dragged to another element is saved there…" |
| … menu and keyboard too | `Board`: "moves by keyboard alone, says so and puts the focus on the moved criterion"; `E2E`: "the same by keyboard alone…", "a phone…" |
| … none can change Include into Exclude | `Crit`: "never changes side: every criteria field to every column"; `Board`: "Move to… lists the other six elements…"; `E2E`: the drop over the other side's list |
| … same data as the document | `Board`: "an edit made on the board is in the document…"; `E2E`: "one form…" |
| 6.1 rail: both entries, active child, `G P` | `Rail`: "nests Protocol and Criteria board…", "with %s the one active entry is %s"; existing `useNavigationShortcuts.test.tsx` |
| 6.6 seven columns, labels follow the review type | `Crit`: "has seven columns…"; `Board`: "shows seven named columns…", "names the columns after the review type…" |
| 6.6 add, edit, remove as in the document | `Board`: "adds, edits and removes a criterion as the document does" |
| 6.6 columns scroll sideways on a phone | `E2E`: "a phone: the board scrolls sideways, the page does not…" |
| 6.6 quiet colours, in the label only, with the name, the same in both views | `ElementLabel.test.tsx`; `tokens.contrast.test.ts`: "the %s chip letter is >= 4.5:1…" |
| 6.7 one save; two fields that clash or merge | `Moves`: all, "a criterion two lists hold survives a colleague removing the other copy" included; `Ledger`: "brings a moved criterion home…"; `E2E`: "two windows…" |
| 6.7 exclusion notice | `Moves`: "a moved exclusion is no removed exclusion…" |
| 6.7 leave guard does not ask between views | `Page`: "changing view with unsaved edits does not ask…" |
| 6.9 a column with no criteria; read-only | `Board`: "a member who is not a manager reads the board and changes nothing"; `E2E`: "read by a member who is not a manager" |
| 6.9 over the 4,000-character AI limit, on the board | `Board`: "warns when the text for the AI is at its limit, and only then", "the warning follows a save made on the board" |
| 6.3 the AI draft mark, one per field | `Board`: "marks a description an AI wrote, until a person changes it"; lists: shipped `CriteriaField` cases |
| 6.9 loading, load error, refused or offline save | `ProtocolPage` owns them above both views: existing `Page` and hook tests; `Page`: "a refused criteria list is reached on the board itself", "a clash found on the board is asked about above it" |
| 6.2 an empty protocol | `Page`: "an empty protocol opens on the start box at the board address…" |
| 6.9 phone header, as amended | `Page`: "offers what is missing in More actions…"; `E2E`: "the bar at …px" |
| 6.1 the group is a label; sidebar contrast | `ProjectSidebar.test.tsx`: "the group label is text…"; `tokens.contrast.test.ts`: "muted-foreground is >= 4.5:1 on the sidebar…", "%s paints no faded muted text" |
| UI: 360px, 44px, keyboard, contrast, axe | `E2E`: "a phone…", "the same by keyboard alone…", "axe is clean in light and dark…" |
