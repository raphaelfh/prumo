---
status: shipped
last_reviewed: 2026-12-22
owner: '@raphaelfh'
shipped_on: 2026-12-22
---

# Protocol document (slice `document`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1138.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Protocol tab becomes one page that reads as a protocol, is edited in place, saves once, always says what is missing, and can show, compare and restore its versions.

**Architecture:** One read (`GET /projects/{id}/protocol`) feeds one hook, `useProtocolDocument`. The edits are a react-hook-form form whose values ARE the nested protocol document; each field subscribes to its own path, so a keystroke renders one field. Zod validates only edited fields. What a form library does not know (which read the edits are measured from, clashes, what was kept) is one small pure module, the ledger. The page component only assembles; start box, notices, body, header actions and dialogs are separate files so the three slices of wave 3 never meet. The old six-tab screen, its two saves and the `/ai-context` REST pair are deleted here.

**Tech Stack:** React 19 + React Compiler, TanStack Query, react-hook-form 7.90 + Zod 4 (constitution §VI), Zustand (leave guard only), shadcn/Radix, Tailwind 4, Vitest + MSW, Playwright + axe; FastAPI, Pydantic v2, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md): section 8 item 2; sections 6.1, 6.2 (without the AI draft), 6.4, 6.5, 6.7, 6.9; the `document` and `every UI slice` rows of section 9. Not here: the board, PICO colours, the AI draft, the connect dialog, the Methods sentence.

## Global Constraints

- **Seats are general engineers: read `$WT/.claude/agents/ship-implementer-frontend.md` (Tasks 2 to 7 and 9) or `ship-implementer-backend.md` (Tasks 1 and 8) first and work by it.** Load the skills it lists, and `frontend-ux` for Tasks 4 to 7. Where that file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/pp-document`, branch `claude/pp-document`, cut from `dev` after `versions` merged. Absolute paths; `pwd` first; never push. It needs its own `npm ci`.
- **Red first.** Every test a task names is written and seen failing before that task's implementation. English only.
- **Database.** This slice adds no migration. The shared local DB must be at `0105_protocol_versions` (`cd "$WT/backend" && uv run alembic current`). If it is not, stop and report. Never upgrade, downgrade, stamp or reset it. `PYTEST <args>` below means `cd "$WT/backend" && uv run pytest <args>`.
- **Save contract (shipped, do not change; ADR 0027).** `PATCH /protocol` takes `{base_version, fields, note, keep}`. `fields` holds ONLY edited leaves; `review_stage` always goes whole. "Keep mine" resends with the ORIGINAL `base_version`, that of the read the page was filled from, plus `keep: [{key, current}]`. Never resend with the `base_version` of a 409. A restore sends `base_version` of the page read.
- **No silent re-base.** When the page takes a newer read while edits survive, an edit whose stored value moved becomes a clash the user sees. Task 3 states the rule and why the server then answers right.
- **Forms (constitution §VI).** Every form here is react-hook-form + Zod: the document, the save note, the start box. Never use RHF's `isDirty` or `dirtyFields` (they compare with form defaults, and look inside lists) and never `form.watch()`.
- **Data path.** component, hook, service (`ErrorResult<T>`, no toast, no throw), `apiClient`. Keys from factories. Types from `types/api/schema.d.ts`; after a backend change run `npm run generate:api-types` and commit both files.
- **Fields** are the standard `Input`, `Textarea`, `Select`, `TagInput`, `Switch` (ADR 0025): `size="sm"`, no height, border or ring class, a real label, the field's question as placeholder. Text grows through the `Textarea` primitive (`field-sizing: content`); write no JavaScript autosize.
- **Page actions** live in the top bar slot (`useSetHeaderActions`), folded into one menu below `@[48rem]/headerbar` (ADR 0026). The Topbar renders ABOVE the page: no page context reaches it, so state goes in by props.
- **`SectionLayout` is extended, never forked.** No `w-56` rail elsewhere.
- **PICO labels are neutral chips.** Colours come with `board`.
- **Words.** Origins read exactly: "Edited", "Drafted with AI", "Written by an AI agent", "Restored from v3", "Starting point", "Changed outside prumo's editor". Never "approved". The exclusion notice is exactly "Decisions already made keep the reason as it was worded." and never carries a number. All text goes through `frontend/lib/copy/`; no key is built at runtime (`check_copy_keys.py` needs quoted literals).
- **React Compiler:** no `try/finally` and no `throw` inside `try` in components or hooks; no refs read in render.
- **Settings-frame gate.** `components/protocol/` is a settings surface for `check_ui_primitives.py` from Task 4 on: no `ui/card`, no `ui/alert`, no literal with an all-sides border and a radius. A banner is a flat line with `role="alert"`.
- **Nothing unused ships.** A symbol may wait for its consumer until Task 7; from Task 7 on, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints` and `python3 scripts/fitness/check_copy_keys.py` are at zero new findings.
- Before each commit: `npm run typecheck && npm run lint` for frontend; for backend `uv run ruff check --fix . && uv run ruff format .` in `backend/`, then `python3 scripts/fitness/check_scope_guards.py` and `python3 scripts/fitness/check_layered_arch.py`.
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **Typing while a save is in flight** → the later text survives and stays unsaved. Test: Task 3.
2. **The tab regains focus and refetches while there are unsaved edits** → edits and their base stay; nothing is overwritten. Test: Task 3.
3. **A second clash after "Keep mine"** → only the new clash is asked about; what was already kept stays kept. Test: Task 3.
4. **Someone else changed the very field that is still being edited when the page takes a newer read** (after a save, or after Load latest) → it is shown as a clash, never overwritten in silence. Tests: Task 3, both paths.
5. **An agent stored free text in a date field** ("January 2015"; a native date input would show it blank) → the text is visible and editable. Test: Task 4.
6. **A pasted text over a field's limit** → that field says why before anything is sent, every edit stays; an over-long value stored long ago and not touched blocks nothing. Tests: Tasks 3 and 4.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | The read returns `needs: [{key, section, minimum, missing}]`, all 21 needed fields, not only the missing ones | One server list. The page can also react to unsaved edits, including emptying a needed field | One small client rule: content count against `minimum` |
| R2 | `project_registration.py` is replaced by `protocol_needs.py`; the Overview fields become `needed_missing` and `needed_total` | The list is no longer about registration only. Nothing but the Overview card reads them | Low |
| R3 | No field catalogue is published. The frontend key union is derived from the generated `ProtocolDocument` type; the catalogue is `Record<ProtocolFieldKey, FieldSpec>` | A new server field then fails the typecheck until it has a place on the page | Low |
| R4 | `ProtocolRead` gains `screening_began_at` | The save summary needs it before the versions list is ever opened | One indexed query per read |
| R5 | `GET` and `PUT /ai-context` are removed with their tests. `PATCH /details` stays | After Task 7 nothing calls the first two. Configuration still saves name and description through `/details`, and the MCP tool shares its schema | An unknown outside caller of `/ai-context` would break. None is documented |
| R6 | `useProjectSettings` narrows to name and description | They are the only fields Configuration edits | Low |
| R7 | The leave guard is a small store. It asks at every way out the shell offers: rail, drawer, `G` shortcuts, `⌘,`, project switcher (open, create, back), user menu (Settings, Projects) and sign-out (menu and `⌘⇧Q`), before the session ends | `BrowserRouter` has no `useBlocker`. The spec says leaving with unsaved edits asks first; sign-out would discard them in silence | The browser's Back button, links in the notification centre and a session that expires by itself are not guarded |
| R8 | An outline item goes to its heading; the header total goes to the first missing field | "Clicking goes to the first one" follows the total in the spec; one row cannot hold two buttons | Low: one handler |
| R9 | Versions is a `Dialog size="lg"`, list beside comparison, stacked on a phone; the restore summary is a second view of the same dialog | A 420px sheet cannot hold a comparison; stacked dialogs are avoided | Restyle |
| R10 | Compare means: what a version changed from the one before (server), and what restoring it would change now (client, from the two documents) | Covers both questions asked in the spec without a new endpoint | Comparing two arbitrary versions is not offered. A restore leaves alone a column its snapshot predates (`restored_columns`); none exists today, so the client comparison is exact until a column is added |
| R11 | Agent writes group when each is by the same connection, directly after the previous one, and at most ten minutes later. The start of screening splits a group | A pairwise rule gives the same groups whatever pages are loaded | A long steady run of writes becomes one entry |
| R12 | Restore is disabled while there are unsaved edits, with the reason. A field typed in while a restore runs follows the no-silent-re-base rule | The API restores whole; merging edits into it would guess | One extra click |
| R13 | "Discard edits" sits in the save dialog, beside the list of what would be lost | The old editor had Cancel; the page still needs a way out | Low |
| R14 | The start box invites "a question or an idea" only, holds 4,000 characters (the review question's limit), and names the limit when passed | Pasting a protocol does nothing useful before `draft`; nothing is listed before it works | `draft` changes that copy and the limit |
| R15 | The rail group ships with Protocol only; no `protocolTab` registry entry yet | One view would draw a one-pill switcher; the board is not there | `board` adds both |
| R16 | Rarely used fields are decided by the LOADED value: empty ones sit behind "More details", filled ones in the page | Deciding per keystroke would move a field while it is typed in | Low |
| R17 | Non-managers get `readOnly` text fields, not `disabled` | They can focus, scroll and copy long text | Restyle |
| R18 | The AI preview and the PICOTS labels are those of the last save | The server owns both | A changed review type relabels only after saving; the page says "as last saved" |
| R19 | The form's values are the nested `ProtocolDocument`. A registry key ("picots.population.description") is already the path RHF reads it as, so keys are used as field names unchanged | RHF splits names on dots; flat dotted keys would need escaping everywhere. Checked on 7.90: lists shrink and empty correctly through both `onChange` and `setValue`, mounted or not | None known |
| R20 | After a save or Load latest, the page sends the `base_version` of the read it now shows, never the older one a surviving edit began from | With the older base, `_merge` skips a value equal to that base as "the caller did not change it": putting back the old text would be dropped with a 200. Clashes found by the page cover what the newer base would hide | None: the cases are worked out in Task 3 |
| R21 | "Keep mine" sends at once only when a save was refused. For a clash the page found itself, it only settles the choice; the user saves when ready | Nobody pressed Save for that text | One extra click |
| R22 | A read with a lower `base_version` than the page's is ignored | Stops a slow older answer from replacing a saved text | If someone undoes an outside change by SQL, an open page keeps the old text until reloaded |
| R23 | `set_ai_context` keeps only `slot_updates`, `picots_enabled` and a required `expected_revision` | Its one remaining caller, the MCP tool, passes exactly these | Tests that set the whole question move to slots |

## File Structure

New code lives in `frontend/components/protocol/`, `frontend/hooks/protocol/` and `frontend/lib/protocol/`.

| File | Responsibility | Later edited by |
|---|---|---|
| `lib/protocol/fields.ts` | key union, catalogue, reading and nesting values | |
| `lib/protocol/changes.ts` | differences between documents, exclusion rule | |
| `lib/protocol/versionGroups.ts` | grouping and the screening divider | |
| `lib/protocol/prosperoMarkdown.ts` | Markdown export | |
| `lib/query-keys/protocol.ts` | `protocolKeys` | |
| `services/protocolService.ts` | the five calls, reading a refusal | |
| `lib/protocol/ledger.ts` | pure: the read in use, clashes, what was kept; every change of base | |
| `lib/protocol/rules.ts` | Zod bounds per field and the resolver that checks edited fields only | |
| `stores/leaveGuard.ts`, `hooks/useLeaveGuard.ts` | leave guard | |
| `hooks/protocol/useProtocolDocument.ts` | the form, load, save, clash, restore | |
| `hooks/protocol/useProtocolField.ts`, `useProtocolFacts.ts` | one field; one small fact derived from the edits | |
| `hooks/protocol/useGoToField.ts` | bring a field into view | **board** |
| `hooks/protocol/invalidateProtocol.ts` | every read a protocol write touches | |
| `components/protocol/ProtocolPage.tsx` | assembly only | nobody |
| `components/protocol/ProtocolBody.tsx` | start box or document | **board** |
| `components/protocol/ProtocolStartBox.tsx`, `lib/copy/protocolStart.ts` | start box and its copy | **draft** |
| `components/protocol/ProtocolNotices.tsx` | what the page must say above its body | **draft** |
| `components/protocol/ProtocolHeaderActions.tsx` | the top bar slot | **connect** |
| `components/protocol/ElementLabel.tsx` | the PICO chip | **board** |
| `components/protocol/ProtocolDocument.tsx`, `ProtocolSection.tsx`, `ProtocolField.tsx`, `CriteriaField.tsx`, `StageField.tsx`, `AiContextPreview.tsx` | the document | |
| `components/protocol/ChangeList.tsx`, `SaveDialog.tsx`, `VersionsDialog.tsx` | comparison, save, history | |

### Seams of wave 3

| Slice | Files it edits | What it consumes, unchanged |
|---|---|---|
| `board` | `components/layout/{sectionViews.ts,sidebarConfig.ts,AppShell.tsx,ProjectSidebar.tsx,MobileSidebar.tsx}`, `components/navigation/SectionViewSwitcher.tsx` (its aria label), `lib/copy/layout.ts`, `index.css` with `test/tokens.contrast.test.ts`, `ElementLabel.tsx`, `ProtocolBody.tsx`, `useGoToField.ts`; new `ProtocolBoard.tsx` and `lib/copy/protocolBoard.ts` | `ProtocolDocumentApi` (`doc.form.setValue` moves a criterion between two lists, mounted or not), `useProtocolField`, `CriteriaField`, `ElementLabel` |
| `draft` | `ProtocolStartBox.tsx`, `lib/copy/protocolStart.ts`, `ProtocolNotices.tsx`, `lib/query-keys/protocol.ts` (one key); backend; `types/api/*` (the only slice that regenerates it) | `doc.start()`, `invalidateProtocol` |
| `connect` | `ProtocolHeaderActions.tsx`, `lib/copy/connectedApps.ts`, `lib/copy/oauthConsent.ts`, the Methods text under `components/reporting` and `lib/reporting`, `docs/how-to/connect-an-ai-agent.md`; new `ConnectClaudeDialog.tsx` | `HeaderAction[]` in the actions file |

One-line exception: `lib/copy/index.ts` registers `protocolBoard` (`board` only; the other two reuse registered namespaces). No wave 3 slice edits `ProtocolPage.tsx`, the ledger, the rules or `useProtocolDocument.ts`.

---

### Task 1: One list of what the protocol needs

**Files:**
- Create: `backend/app/services/protocol_needs.py`, `backend/tests/unit/test_protocol_needs.py`
- Delete: `backend/app/services/project_registration.py`, `backend/tests/unit/test_project_registration.py`
- Modify: `backend/app/services/{protocol_fields,protocol_page_service,project_overview_service}.py`, `backend/app/schemas/{protocol,project_overview}.py`, `backend/AGENTS.md`, `frontend/types/api/*` (generated), `frontend/components/overview/OverviewCards.tsx`, `frontend/lib/copy/overview.ts`
- Test: `backend/tests/integration/{test_protocol_page_read,test_project_overview_service,test_project_overview_endpoint}.py`, `backend/tests/unit/{test_project_protocol_endpoint_unit,test_project_overview_endpoint_unit}.py`, `frontend/components/overview/__tests__/OverviewCards.test.tsx`, `frontend/test/helpers/overviewFixtures.ts`

**Interfaces:**
- Consumes: `field_values(snapshot) -> dict[str, ProtocolFieldValue]`, `snapshot_of(project)`, `PROTOCOL_FIELDS`, `ScreeningRepository(db).first_enrolled_at(project_id=...)`.
- Produces:
  - `ProtocolField.needed: int = 0` in `protocol_fields.py`: how many non-blank items the field needs, 0 when it is not needed
  - `schemas.protocol.ProtocolNeed(key: str, section: ProtocolSection, minimum: int, missing: bool)`
  - `protocol_needs.protocol_needs(values: Mapping[str, ProtocolFieldValue]) -> list[ProtocolNeed]`, registry order, pure
  - `ProtocolRead.needs: list[ProtocolNeed]` and `ProtocolRead.screening_began_at: datetime | None`
  - `OverviewProtocol.needed_missing: int`, `needed_total: int` (replacing `registration_missing`, `registration_total`)

The needed fields, exactly (21):

| Section | Keys (`m.` stands for `protocol_metadata.`) |
|---|---|
| question | `review_title`, `m.review_question`, `condition_studied`, `review_rationale`, `review_keywords` (minimum **3**) |
| eligibility | `picots.population.description`, `picots.index_models.description`, `picots.outcomes.description`, `study_design.types` |
| searches | `m.databases` |
| methods | `m.screening_plan`, `m.data_extraction_plan`, `m.rob_plan`, `m.data_synthesis_strategy` |
| registration | `m.start_date`, `m.named_contact`, `m.named_contact_email`, `m.organisational_affiliation`, `m.funding`, `m.conflicts_of_interest`, `m.country` |

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_protocol_needs.py; `_values(**snapshot)` = field_values over an all-empty snapshot
def test_the_needed_fields_and_their_sections():
    needs = protocol_needs(_values())
    assert {(n.section, n.key) for n in needs} == NEEDED   # the table above, spelled out as literals
    assert len(needs) == 21 and all(n.missing for n in needs)
    assert {n.key: n.minimum for n in needs if n.minimum != 1} == {"review_keywords": 3}

@pytest.mark.parametrize(("keywords", "missing"), [
    ([], True), (["a", "b"], True), (["a", "b", " "], True), (["a", "b", "c"], False)])
def test_three_keywords_are_needed(keywords, missing): ...

def test_blank_text_is_missing_and_the_comparator_is_never_needed(): ...
    # condition_studied "  " -> missing; no key starts with "picots.comparator_models"

# test_protocol_page_read.py
async def test_the_page_and_the_overview_agree_on_what_is_missing(db_session): ...
    # store a title and two keywords; the count of missing in page["needs"] equals
    # build_overview(...).protocol.needed_missing == 20, needed_total == 21
async def test_the_page_says_when_screening_began(db_session): ...
    # null first; after enroll_articles it equals the list endpoint's screening_began_at
```

  In `OverviewCards.test.tsx`: `needed_missing: 3, needed_total: 21` renders "3 of 21 needed fields missing"; `needed_missing: 0` renders "Nothing needed is missing". Update the other named tests to the new names; the endpoint unit test builds `ProtocolRead` with `needs=[]` and `screening_began_at=None`.

- [ ] **Step 2: Run** `PYTEST tests/unit/test_protocol_needs.py tests/integration/test_protocol_page_read.py tests/integration/test_project_overview_service.py -q` and `npx vitest run frontend/components/overview`. Expected: FAIL, no module `protocol_needs`, missing keys.
- [ ] **Step 3: Implement.** `needed` is set in the registry through the existing builders (`_plain`, `_nested`, `_meta` take a mapping of name to minimum). `read_protocol` fills both new fields; `build_overview` counts over `field_values(snapshot_of(project))`. Copy: `neededMissing: '{{missing}} of {{total}} needed fields missing'`, `neededComplete: 'Nothing needed is missing'`; delete `registrationMissing` and `registrationComplete`. In `backend/AGENTS.md` § Ownership guards add one line after the `versioned_write` bullet: what a protocol still needs is `protocol_needs.protocol_needs`, asked by the page and the Overview; never re-derive it.
- [ ] **Step 4: Run** `npm run generate:api-types`, the commands of Step 2, the two endpoint unit tests, `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): one list of what the protocol needs, for the page and the Overview`

---

### Task 2: The rail group and the leave guard

**Files:**
- Create: `frontend/components/layout/SidebarNavNest.tsx`, `frontend/components/layout/LeaveGuardDialog.tsx`, `frontend/stores/leaveGuard.ts`, `frontend/hooks/useLeaveGuard.ts`
- Modify: `frontend/components/layout/{sidebarConfig.ts,ProjectSidebar.tsx,MobileSidebar.tsx,AppShell.tsx,SidebarHeader.tsx,UserMenu.tsx}`, `frontend/hooks/{useNavigationShortcuts,useGlobalShortcuts,useProjectsList,useCreateProject}.ts`, `frontend/lib/copy/layout.ts`
- Test: `frontend/components/layout/{sidebarConfig.test.ts,ProjectSidebar.test.tsx,UserMenu.test.tsx,SidebarHeader.test.tsx}`, `frontend/test/hooks/useNavigationShortcuts.test.tsx`, new `frontend/test/hooks/useLeaveGuard.test.tsx`

**Interfaces:**
- Consumes: `resolveProjectSection(searchParams)` from `@/lib/projectSection`.
- Produces:

```ts
// sidebarConfig.ts
export interface SidebarNavNestConfig { nest: 'planning'; label: string; icon: LucideIcon; items: SidebarNavItem[] }
// SidebarSection.items: Array<SidebarNavItem | SidebarNavNestConfig>; sidebarItems stays the flat list
// deriveSidebarNav returns groups whose items are SidebarNavEntry | { id: 'planning'; label; icon; children: SidebarNavEntry[] }

// stores/leaveGuard.ts (zustand)
interface LeaveGuardState {
  stays: ((to: string) => boolean) | null;   // set while a page holds unsaved edits
  pending: (() => void) | null;              // what waits for an answer
}
// hooks/useLeaveGuard.ts
export function useLeaveGuard(active: boolean, stays: (to: string) => boolean): void
export function useGuardedNavigate(): (to: string, options?: NavigateOptions) => void
export function useGuardedAction(): (run: () => void) => void        // always leaves: sign-out
```

- [ ] **Step 1: Write the failing tests**

```ts
// sidebarConfig.test.ts
it('nests Protocol under Planning & Protocol, open, with nothing else listed', ...)
  // Project group ids: ['overview', 'planning', 'settings']; children ids ['protocol'],
  // path '/projects/p1?tab=protocol', shortcut 'P'
it('marks the child, never the group, as active', ...)   // activeTab 'protocol'
it('keeps every section routable', ...)                  // sidebarItems ids unchanged and in order

// ProjectSidebar.test.tsx
it('renders the group as a labelled group without a button of its own', ...)
  // getByRole('group', {name: 'navPlanning'}) contains button 'navProtocol';
  // queryByRole('button', {name: 'navPlanning'}) is null

// useLeaveGuard.test.tsx: a harness page calls useLeaveGuard(dirty, stays); ProjectSidebar with the REAL SidebarHeader and
// SidebarFooter, MobileSidebar, both shortcut hooks and LeaveGuardDialog are mounted around it; the project list and create are stubbed
it.each([
  'rail item', 'phone menu item', 'G A', 'G H', 'mod+,',
  'switcher: another project', 'switcher: a project just created', 'switcher: back to projects',
  'user menu: Settings', 'user menu: Projects',
])('%s asks before leaving unsaved edits', ...)
  // the URL has not moved, an alertdialog is open; "Leave without saving" then lands on the expected URL
it.each(['user menu: Sign out', 'mod+shift+Q'])('%s asks before the session ends', ...)
  // signOut not called while the question is open; called once after "Leave without saving"; never after "Keep editing"
it('signs out at once when nothing is unsaved', ...)
it('Keep editing stays and asks again next time', ...)
it('does not ask for another view of the same page, nor when nothing is unsaved', ...)
it('asks the browser before a reload only while there are unsaved edits', ...)
  // fireEvent(window, new Event('beforeunload', {cancelable: true})): defaultPrevented true, then false when clean
it('forgets a waiting navigation when the page goes away', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/layout frontend/test/hooks/useLeaveGuard.test.tsx frontend/test/hooks/useNavigationShortcuts.test.tsx frontend/test/sidebar-qa-tab.test.ts frontend/test/projectSectionNav.test.tsx`. Expected: FAIL on the new cases only.
- [ ] **Step 3: Implement the group.** `SidebarNavNest({label, icon, children})` is shared by rail and drawer: `role="group"` with `aria-labelledby`, a plain text row (icon and label, `text-[13px] text-muted-foreground`, same height and padding as a nav item, no hover) and the children indented by `pl-4`. It is always open and holds no state. Icon `NotebookPen`; copy `layout.navPlanning: 'Planning & Protocol'`.
- [ ] **Step 4: Implement the guard.** `useLeaveGuard` sets `stays` and a `beforeunload` listener while `active`, and clears both and `pending` on cleanup. `useGuardedNavigate` navigates at once when `stays` is null or `stays(to)` is true, otherwise stores the navigation in `pending`. `LeaveGuardDialog` is mounted once in `AppShell`, open while `pending` is set. Leaving clears `stays` first, then runs `pending`. Copy in `layout`: `leaveTitle: 'Leave without saving?'`, `leaveBody: 'Your unsaved edits will be lost.'`, `leaveStay: 'Keep editing'`, `leaveConfirm: 'Leave without saving'` (destructive action). `useGuardedAction` stores its action whenever `stays` is set. Replace `useNavigate` by `useGuardedNavigate` in every file listed. Both sign-outs (`UserMenu.handleSignOut`, `⌘⇧Q`) wrap the whole action, `signOut()` included, in `useGuardedAction`; their own navigation to `/auth` stays plain. A created project already exists when the question appears: "Keep editing" stays on this page and the new project is in the switcher.
- [ ] **Step 5: Run** Step 2 again plus `npx vitest run frontend/test/appShell.routes.test.tsx frontend/test/Dashboard.hub.test.tsx`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(shell): planning group in the rail and a question before losing unsaved edits`

---

### Task 3: One state for the page: load, edit, save, clash, restore

**Files:**
- Create: `frontend/lib/protocol/{fields,rules,ledger}.ts`, `frontend/lib/query-keys/protocol.ts`, `frontend/services/protocolService.ts`, `frontend/hooks/protocol/{useProtocolDocument,useProtocolField,useProtocolFacts,invalidateProtocol}.ts`, `frontend/lib/copy/protocolFields.ts`, `frontend/test/helpers/protocolFixtures.ts`
- Modify: `frontend/lib/copy/index.ts` (register `protocolFields`)
- Test: `frontend/lib/protocol/{fields,rules,ledger}.test.ts`, `frontend/test/hooks/useProtocolDocument.test.tsx` (MSW)

**Interfaces:**
- Consumes: the five routes; `ProtocolRead` with `needs` and `screening_began_at`; `runsKeys.all`, `invalidateScreening`, `projectsListKey(userId)`; `useForm`, `useController`, `zodResolver`.
- Produces:

```ts
// lib/protocol/fields.ts
export type ProtocolFieldKey   // every leaf path of components['schemas']['ProtocolDocument']; also its RHF field name
export type FieldValue = string | boolean | string[] | Record<string, string> | null;
export type ProtocolSectionId = 'question' | 'eligibility' | 'searches' | 'methods' | 'registration';
export type SlotKey = 'population' | 'index_models' | 'comparator_models' | 'outcomes' | 'timing' | 'setting_and_intended_use';
export type FieldControl = 'title' | 'line' | 'email' | 'url' | 'prose' | 'date' | 'tags' | 'criteria'
  | 'switch' | 'reviewType' | 'status' | 'stage';
export interface FieldSpec {
  section: ProtocolSectionId; control: FieldControl; label: ProtocolFieldsCopyKey;
  ask?: ProtocolFieldsCopyKey; slot?: SlotKey; rare?: true;
}
export const PROTOCOL_FIELDS: Record<ProtocolFieldKey, FieldSpec>;    // in page order
export type Edits = Partial<Record<ProtocolFieldKey, FieldValue>>;
export function readValue(document: ProtocolDocument, key: ProtocolFieldKey): FieldValue;
export function sameValue(a: FieldValue, b: FieldValue): boolean;     // by content: blank list items and the stage's key order ignored
export function contentCount(value: FieldValue): number;              // non-blank text 1; list: non-blank items; true 1; a started stage 1
export function applyEdits(document: ProtocolDocument, edits: Edits): ProtocolDocument;
export function editsOf(values: ProtocolDocument, read: ProtocolRead): Edits;   // leaves that differ from read.document
export function fieldsOf(edits: Edits): ProtocolFieldsWrite;          // nested; blank list items dropped
export function fieldLabel(key: ProtocolFieldKey, labels: Record<string, string>): string;  // "Population: Include"
export function fieldId(key: ProtocolFieldKey): string;               // 'protocol-' + key with '.' as '-'
export function openNeeds(edits: Edits, read: ProtocolRead): ProtocolNeed[];    // needs still open, unsaved edits counted

// lib/protocol/rules.ts
export const PROTOCOL_RULES: Record<ProtocolFieldKey, z.ZodType>;     // the bounds the API declares, nothing stricter
export const protocolResolver: Resolver<ProtocolDocument, { read: ProtocolRead }>;  // zodResolver over the edited leaves only

// lib/protocol/ledger.ts (pure)
export interface Ledger {
  read: ProtocolRead;               // what the form was last filled from: text, base_version, marks, needs
  clashes: ProtocolClash[];         // waiting for a choice
  kept: ProtocolClash[];            // "Keep mine" was chosen over this stored value
  refused: { note: string } | null; // a save the server refused, waiting for the choice
  started: boolean;                 // "Fill it in myself" was used
}
export function adopt(ledger: Ledger, read: ProtocolRead, edits: Edits): Ledger;    // same object when it does not apply
export function refuse(ledger: Ledger, clashes: ProtocolClash[], note: string): Ledger;
export function keep(ledger: Ledger): Ledger;
export function settle(ledger: Ledger, edits: Edits, read: ProtocolRead, sent: Edits): { ledger: Ledger; values: ProtocolDocument };
export function rebase(ledger: Ledger, edits: Edits, read: ProtocolRead): { ledger: Ledger; values: ProtocolDocument };
export function saveBody(ledger: Ledger, edits: Edits, note: string): ProtocolSave;

// lib/query-keys/protocol.ts: protocolKeys.{all, project(id), document(id), versions(id), version(id, number)}

// hooks/protocol/useProtocolDocument.ts
export function useProtocolRead(projectId: string): UseQueryResult<ProtocolRead, Error>;
export type SaveOutcome = 'saved' | 'clash' | 'invalid' | 'failed';
export interface ProtocolDocumentApi {
  projectId: string; form: UseFormReturn<ProtocolDocument, { read: ProtocolRead }>; ledger: Ledger; saving: boolean;
  validate(): Promise<boolean>; save(note: string): Promise<SaveOutcome>;
  keepMine(): Promise<SaveOutcome | 'kept'>; loadLatest(): Promise<boolean>;
  discard(): void; start(question: string): void;
  restore(number: number): Promise<'restored' | 'stale' | 'failed'>;
}
export function useProtocolDocument(projectId: string, initial: ProtocolRead): ProtocolDocumentApi;  // mounted once the read exists
// hooks/protocol/useProtocolField.ts
export function useProtocolField<V extends FieldValue>(doc: ProtocolDocumentApi, key: ProtocolFieldKey):
  { value: V; setValue(v: V): void; onBlur(): void; edited: boolean; aiDraft: boolean; error?: string };
// hooks/protocol/useProtocolFacts.ts: renders its caller only when the answer changes
export function useProtocolFact<P extends string | number | boolean>(doc, select: (edits: Edits, ledger: Ledger) => P): P;
export const isDirty, isStarting: (edits: Edits, ledger: Ledger) => boolean;
export const openClashKeys: (edits: Edits, ledger: Ledger) => string;   // keys joined by ',': a clash whose field is no longer edited is none
// hooks/protocol/invalidateProtocol.ts
export function invalidateProtocol(queryClient, projectId: string, userId: string | undefined): Promise<unknown>;
```

**How the form is wired** (probed on react-hook-form 7.90 outside the app: one field rendered per keystroke and the page not at all, lists shrinking and emptying whether mounted or not, one reset keeping node and focus, a stored over-long value passing while untouched)

- `useForm({ defaultValues: initial.document, mode: 'onTouched', resolver: protocolResolver, context: { read: ledger.read } })`. No `<form>` element around the page. `ledger` is `useState` in the hook: it changes on load, save, refusal and choice, never on a keystroke.
- `useProtocolField` is `useController({ control, name: key, exact: true })`. Lists and the stage are one value each: always replaced whole, never `useFieldArray`.
- `useProtocolFact` is `useSyncExternalStore` over `form.subscribe({ formState: { values: true } })` and `editsOf(form.getValues(), ledger.read)`. Do not use `useWatch({ compute })`: it keeps an old closure when only the ledger moves.
- A new base is applied by ONE `form.reset(values)` with the merged document `settle` or `rebase` returns, then `setLedger`. A focused text box keeps its node and its focus.
- `protocolResolver` runs `zodResolver` on a loose nested schema holding only the leaves in `editsOf(values, context.read)`. A list's bounds are checks on the list, so the message lands on the field. Every text rule also refuses U+0000.
- A 422 that Zod did not foresee goes on its field with `form.setError`; one with no field is a toast.

**The rules of the ledger**

- `adopt` (a background read): applies only when there are no edits and `read.base_version >= ledger.read.base_version`.
- `keep`: `clashes` move to `kept` (same key replaced), `refused` stays for the resend.
- `settle` (after a save or restore) and `rebase` (Load latest) both do this for every edit `k` with value `m`:
  - what the user last saw stored is `seen` = `sent[k]` if it was sent, else the `current` in `kept` if "Keep mine" was already chosen for it, else the old read's value; the new stored value is `now = new read[k]`;
  - `m` equals `now`: no edit any more;
  - `settle` and `m` equals `sent[k]`: no edit any more;
  - `rebase` and `k` is a clash waiting for a choice: the edit goes, theirs is taken;
  - otherwise the edit survives, and if `seen` differs from `now` it becomes a clash `{key: k, current: now}`.
  Then `kept` and `refused` are cleared. The document returned is the new read with the surviving edits on it.
- While `openClashKeys` is not empty, saving is off.

**Which `base_version` and `keep` go out.** Always `base_version = ledger.read.base_version` and `keep = ledger.kept`. After a refusal the read has not changed, so this is the original base, as the contract demands. After `settle` or `rebase` it is the newer read's: every surviving edit was either typed over a stored value that is still the same there, or was shown as a clash and answered. With `c` = the new read's value, `o` = the value an edit began from, `m` = mine, `l` = stored when the save arrives, the server's `_merge` answers:

| Case | Sent | `_merge` |
|---|---|---|
| `o = c`, `l = c` | base new | `current == base`: written |
| `o = c`, `l ≠ c` | base new | 409 with `l` |
| `o ≠ c`, no choice yet | nothing: saving is off | |
| `o ≠ c`, kept, `l = c` | base new, keep `{k, c}` | `current == base`: written; the keep entry does nothing |
| `o ≠ c`, kept, `l ≠ c` | base new, keep `{k, c}` | `kept != current`: 409 with `l` |
| `o ≠ c`, kept, `m = o` (mine is the old text) | base new, keep `{k, c}` | `m != base`: written. With the OLD base it is skipped as unchanged and lost |
| refused save, kept, `l` still the value shown | original base, keep `{k, l}` | written, other fields merged |

**The catalogue** (page order; `m.` = `protocol_metadata.`; copy keys are camelCase of the last path part plus `Label` / `Ask`; "rare" goes behind More details when empty):

| Key | Control | Label | Question |
|---|---|---|---|
| `review_title` | title | Title | What will the review be called? |
| `m.review_question` | prose | Review question | What do you want to find out? |
| `review_type` | reviewType | Review type | What kind of review is it? |
| `condition_studied` | line | Condition | Which condition or topic is it about? |
| `review_rationale` | prose | Rationale | Why is this review needed? |
| `review_keywords` | tags | Keywords | Which words describe it? At least three. |
| `m.check_similar` | prose, rare | Similar reviews | Which similar reviews exist, and how does this one differ? |
| `m.original_language_title` | title, rare | Title in the original language | What is the title in the original language? |
| `m.is_living_review` | switch, rare | Living review | |
| `picots.population.description` | prose | *server label* | Who is studied? |
| `picots.index_models.description` | prose | *server label* | What is being evaluated? |
| `picots.comparator_models.description` | prose | *server label* | What is it compared with? |
| `picots.outcomes.description` | prose | *server label* | Which results matter? |
| `picots.timing.description` | prose | *server label* | When is it measured, and over how long? |
| `picots.setting_and_intended_use.description` | prose | *server label* | Where, and how will it be used? |
| `picots.*.inclusion`, `eligibility_criteria.inclusion` | criteria | Include | Include studies that… |
| `picots.*.exclusion`, `eligibility_criteria.exclusion` | criteria | Exclude | Exclude studies that… |
| `eligibility_criteria.notes` | prose, rare | Notes on the general criteria | What else should reviewers know about these criteria? |
| `study_design.types` | tags | Study designs | Which study designs count? |
| `study_design.notes` | prose, rare | Notes on study designs | What else defines an accepted design? |
| `review_context` | prose, rare | Context | In which clinical or social context? |
| `m.study_date_restrictions` | line, rare | Study dates | Is there a limit on when studies were published? |
| `m.additional_outcomes` | prose, rare | Additional outcomes | Which other outcomes will you look at? |
| `picots_enabled` | switch | Send to the AI | |
| `m.databases` | tags | Databases | Where will you search? |
| `m.search_date_from` / `m.search_date_to` | date | Search from / Search to | From when? / Until when? |
| `m.language_restrictions` | line | Languages | Is there any language limit? |
| `search_strategy` | prose | Search strategy | Which terms and filters will you use? |
| `m.other_id_methods` | prose, rare | Other sources | How else will you find studies? |
| `m.unpublished_studies` | prose, rare | Unpublished studies | Will you look for unpublished studies? |
| `m.published_search_url` | url, rare | Link to the search strategy | Where is the full strategy published? |
| `m.screening_plan` | prose | Study selection | Who screens the records, and who settles conflicts? |
| `m.data_extraction_plan` | prose | Data extraction | Who extracts the data, and how is it checked? |
| `m.rob_plan` | prose | Risk of bias | Which tool will you use, and who applies it? |
| `m.data_synthesis_strategy` | prose | Synthesis | How will the results be combined? |
| `m.subgroups` | prose, rare | Subgroups | Which groups will you compare? |
| `m.reporting_bias` | prose, rare | Reporting bias | How will you judge missing results? |
| `m.certainty` | prose, rare | Certainty of evidence | How will you grade the certainty? |
| `m.start_date` / `m.completion_date` | date | Start date / Expected end date | When does it start? / When should it end? |
| `m.named_contact` | line | Contact name | Who answers for this review? |
| `m.named_contact_email` | email | Contact email | Which address can people write to? |
| `m.organisational_affiliation` | line | Affiliation | Which institution is behind it? |
| `m.country` | line | Country | In which country is it based? |
| `m.funding` | prose | Funding | Who pays for it? Write None if nobody does. |
| `m.conflicts_of_interest` | prose | Conflicts of interest | What should readers know? Write None if there are none. |
| `m.review_stage` | stage, rare | Stage of the review | |
| `m.review_status` | status, rare | Status | Where does the review stand? |
| `m.publication_plans` | prose, rare | Publication plans | Where will you publish it? |
| `m.registration_id` | line, rare | Registration ID | Which ID did the registry give you? |
| `m.published_protocol_url` | url, rare | Link to the protocol | Where is the protocol published? |
| `m.other_registration_details` | prose, rare | Other registration details | Is it registered anywhere else? |
| `m.same_author_existing_review` | prose, rare | Earlier review by the same authors | Have you reviewed this topic before? |
| `m.additional_info` | prose, rare | Additional information | What else should be on record? |

- [ ] **Step 1: Write the failing tests.** `protocolFixtures.ts` exports `protocolRead(over)`: a complete, valid `ProtocolRead` (all 21 needs, `can_edit: true`, `base_version: 3`), and `sampleValue(key)`: a distinct non-empty value for each key.

```ts
// fields.test.ts
it('has a place for all 67 fields, in the sections of the spec', ...)
  // counts: question 9, eligibility 27, searches 8, methods 7, registration 16
it('nests only the edited leaves and sends the stage whole', ...)
  // fieldsOf({'picots.population.inclusion': ['Adults', ' '], 'protocol_metadata.review_stage': stage})
  // toEqual {picots: {population: {inclusion: ['Adults']}}, protocol_metadata: {review_stage: stage}}, stage with six phases
it('round-trips every field through applyEdits, editsOf and readValue', ...)   // all keys, sampleValue
it('counts a needed field emptied or filled before saving', ...)      // two keywords stay open, three close the need

// rules.test.ts
it('declares for every field exactly the bounds the API declares', ...)
  // maxLength, maxItems and item maxLength read from types/api/openapi.json (ProtocolFieldsWrite, $refs followed):
  // the bound passes, one more fails; a field without a bound takes 100,000 characters
it('checks only edited fields', ...)                                  // stored 3,000-character funding (limit 2,000), title edited: valid

// ledger.test.ts
it('after a save, a field someone else changed meanwhile becomes a clash', ...)
  // read v3 funding 'old'; sent {review_title}; new read v5 funding 'theirs'; edit funding 'mine'
  // clashes [{key: 'protocol_metadata.funding', current: 'theirs'}]; values keep 'mine'
it('after Load latest, another field someone changed becomes a clash too', ...)
  // clash on the title; edit funding 'mine'; new read funding 'theirs': title takes theirs, funding clashes
it('text typed over a value still stored survives without a question, in both paths', ...)
it('text typed during the save of the same field is measured from what was sent', ...)   // sent 'a', stored 'a', typed 'ab': no clash
it('does not ask again about a choice already made', ...)
  // funding kept over 'theirs'; the resend clashes on the title; Load latest: funding still 'theirs' is no clash
it('an older read never replaces a newer one', ...)                   // base_version 3 after 4: same object
it('sends the original base after a refusal and the new base after a re-base', ...)      // saveBody: 3 with keep; then 5
it('keeping the old text over theirs is still sent', ...)             // mine equals the first base: present in fields

// useProtocolDocument.test.tsx, MSW; every request body is captured
it('sends only the edited leaves with the base of the read', ...)
  // toEqual {base_version: 3, fields: {review_title: 'New'}, note: 'why', keep: []}
it('names the clash, keeps every edit and does not toast', ...)       // 409 FIELD_CLASH
it('Keep mine resends the same fields with the original base, the note and the clashes seen', ...)
it('a second clash keeps the first answer', ...)
  // first 409 on review_title, then 409 on condition_studied: the third body keeps both keys
it('Keep mine on a clash the page found sends nothing until Save', ...)
it('Load latest takes theirs for the clash, keeps the other edits, and the next save uses the new base', ...)
  // resolves true; next body base_version 5, without review_title
it('a failed Load latest resolves false and leaves clashes, edits and base alone', ...)
it('a refetch on focus never replaces unsaved edits or their base', ...)
it('a read that started before the save and answers after it changes nothing', ...)
  // delayed GET (base 3) resolves after PATCH answered base 4: the form and the cache still hold the saved text
it('keeps text typed while the save was in flight', ...)
it('an over-long edit is refused before any request, on its field', ...)
it('puts a refusal only the server knows on its field and keeps the edits', ...)
  // 422 details.errors [{loc: ['body','fields','protocol_metadata','funding'], msg: '…'}]
it('offline: fails, keeps the edits, invalidates nothing', ...)
it('a save and a restore refresh every view that shows the protocol', ...)
  // versions, runsKeys.all, screeningKeys.project('p1'), projectsListKey('u1'); never projectKeys.all
it('a restore refused as stale reloads the page read', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/test/hooks/useProtocolDocument.test.tsx`. Expected: FAIL, modules missing.
- [ ] **Step 3: Implement.** `ProtocolFieldKey` is a recursive template-literal type over the document type; a node is a leaf when it is a string, boolean, array or an index-signature record (`string extends keyof V`). It must be assignable to `FieldPath<ProtocolDocument>`. The read uses `refetchOnMount: 'always'`, `staleTime: 0` and `refetchOnWindowFocus: true` (the app default is off), so an agent's write appears when the user comes back; an effect hands each result to `adopt`, and to `form.reset` when `adopt` took it. On success of a save or restore, in this order: `await queryClient.cancelQueries({ queryKey: protocolKeys.document(id) })`, `setQueryData`, `settle` with one reset, then `invalidateProtocol`. `loadLatest` fetches through the same query and calls `rebase`; its failure is returned, not thrown. `protocolService` also exports `clashesOf(error): ProtocolClash[] | null` (409 `FIELD_CLASH`) and `fieldErrorsOf(error)` (422: each `loc` without `body`, `fields` mapped to its longest known key, so a list index lands on its list). The generated write type marks defaulted leaves as required: one commented cast in `fieldsOf`. Limit messages come from copy: "At most {{n}} characters", "At most {{n}} items", "Each item holds at most {{n}} characters".
- [ ] **Step 4: Run** Step 2 again, then `npm run build` (the React Compiler must take the new hooks). Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): one form for the page: edits, save, clash and restore`

---

### Task 4: The document, edited in place

**Files:**
- Create: `frontend/components/protocol/{ProtocolDocument,ProtocolSection,ProtocolField,CriteriaField,StageField,ElementLabel,AiContextPreview}.tsx`, `frontend/hooks/protocol/useGoToField.ts`
- Rewrite: `frontend/lib/copy/protocol.ts`: from here on it holds the page's own copy only. Keys the old screen still reads stay until Task 7.
- Modify: `frontend/components/settings/{SectionLayout,TagInput}.tsx`, `scripts/fitness/check_ui_primitives.py`, `backend/tests/unit/scripts/test_check_ui_primitives_canary.py`
- Test: `frontend/components/settings/{SectionLayout,TagInput}.test.tsx`, new `frontend/components/protocol/__tests__/ProtocolDocument.test.tsx`

**Interfaces:**
- Consumes: Task 3's `ProtocolDocumentApi`, `PROTOCOL_FIELDS`, `useProtocolField`, `useProtocolFact`, `openNeeds`, `contentCount`, `fieldId`, `fieldLabel`; the existing `useActiveSection(ids)` (`hooks/extraction/useActiveSection.ts`: `activeId`, `registerSection`, `scrollToSection`) and `scrollIntoPane` (`lib/runs/paneScroll.ts`).
- Produces:

```ts
// SectionLayout: two additions, both optional; Configuration and User settings are unchanged
//   items[].status?: ReactNode            shown after the label, in the rail and in the phone strip
//   current?: 'page' | 'location'         aria-current of the active item; 'location' for a page that scrolls
<ProtocolDocument doc={ProtocolDocumentApi} />
<ProtocolSection doc section={ProtocolSectionId} registerSection />
<ProtocolField doc fieldKey={ProtocolFieldKey} />
<CriteriaField doc fieldKey />              // one Include or Exclude list
<ElementLabel slot={SlotKey} label={string} htmlFor={string} />
export function useGoToField(): (key: ProtocolFieldKey) => void
```

- [ ] **Step 1: Write the failing tests**

```tsx
// SectionLayout.test.tsx
it('shows a status after the label and marks the place in a scrolling page', ...)
  // status 'x2' inside button Alpha; aria-current="location" with current="location"

// TagInput.test.tsx
it('text left in the add row is added when the field is left', ...)

// test_check_ui_primitives_canary.py: the PicotsPane.tsx case becomes frontend/components/protocol/X.tsx (red until the scope moves)

// ProtocolDocument.test.tsx, rendered over the real hook with a fixed read
it.each(ALL_KEYS)('%s shows its stored value and takes an edit', ...)
  // document filled with sampleValue; each value is on screen; an edit is in editsOf(form.getValues(), read)
it('an empty field asks its question and has a real label', ...)
  // getByLabelText('Population') has placeholder 'Who is studied?'
it('rare fields wait behind More details only while empty', ...)
  // empty: 'Funding' visible, 'Publication plans' not; the section's button opens them; filled: visible at once
it('a stored free-text date is shown as text', ...)          // 'January 2015' in a text input; '2026-01-05' in type=date
it('an unknown stored status is still shown', ...)
it('criteria are added, edited in place and removed; an emptied one goes on blur', ...)
it('the title keeps no line break', ...)                      // pasting 'A\nB' gives 'A B'
it('the outline says Done or how many are left, and follows unsaved edits', ...)
it('an outline item scrolls to its heading and focuses it', ...)
it('a field written by an AI is marked until it is edited', ...)   // 'AI draft' in the accessible description
it('a field past its limit says so once left, linked to the control', ...) // aria-invalid + aria-describedby
it('a stored value past its limit says nothing until it is edited', ...)
it('a member who is not a manager reads every field and changes none', ...)
  // text fields readOnly, selects and switches disabled, no add or remove control
it('typing renders only the field typed in', ...)
  // <Profiler id="methods"> around that section; type 20 characters in the title; onRender not called again; the page component renders 0 times
it('shows the AI text as last saved, and warns at the limit', ...)
  // preview of 4000 characters: '4,000 / 4,000' and the warning; null: 'Nothing yet.'
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol frontend/components/settings` and `PYTEST tests/unit/scripts/test_check_ui_primitives_canary.py -q`. Expected: FAIL, components missing, one canary case.
- [ ] **Step 3: Implement the document.**
  - `ProtocolDocument` renders `SectionLayout` with the five sections (labels: Research question, Eligibility, Searches, Methods, Registration) and one column of `max-w-3xl`, field under label. A section is `<section aria-labelledby tabIndex={-1}>` with an `h2` in `SECTION_HEADING`. Only leaf components follow the edits: the outline status (`useProtocolFact`) and the fields. `ProtocolDocument` and `ProtocolSection` read `doc.ledger.read` alone.
  - Outline status: a `Check` icon with sr-only "Done", or "2 left".
  - `title` is a `Textarea` that turns line breaks into spaces. A `date` control is `type="date"` when the value is empty or `YYYY-MM-DD`, else a text input. `reviewType` and `status` reuse `REVIEW_TYPES` and the status labels; a value outside the list is added as an option.
  - A PICOTS slot is one block: the chip as the label of the description, then its Include and Exclude lists, whose accessible names carry the slot ("Population: Include"). "General criteria" is a block of the same shape.
  - `CriteriaField`: each criterion is an autosizing `Textarea size="sm"` with a remove `IconButton`; one more row adds (Enter, its button, or leaving it with text, so a half-typed criterion is never lost by pressing Save). Tags use `TagInput`, which from now on also adds on blur; that is its only behaviour, no prop.
  - Rare fields follow R16, with a Radix `Collapsible` at the end of the section: "More details".
  - Eligibility opens with one line, "The elements, the general criteria and the study designs are sent to the AI. The rest of the protocol is not.", and ends with the "Send to the AI" switch and `AiContextPreview` (collapsed, "What the AI is sent, as last saved", counter `n / 4,000`, and at 4,000 "Only the first 4,000 characters reach the AI."). Registration opens with "Team members are managed in Configuration, Team."
  - Read-only text fields take `read-only:bg-muted`.
  - In `check_ui_primitives.py`, `SETTINGS_FRAME_SCOPE` lists `frontend/components/protocol/` in place of `frontend/components/project/PicotsPane.tsx`.
- [ ] **Step 4: Implement `useGoToField`**: find `fieldId(key)`, `scrollIntoPane(el, 'center')`, focus with `preventScroll`.
- [ ] **Step 5: Run** Step 2 again and `python3 scripts/fitness/check_ui_primitives.py && python3 scripts/fitness/check_button_scale.py`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(protocol): the protocol as one document, edited in place`

---

### Task 5: What changed, the save dialog and the Markdown export

**Files:**
- Create: `frontend/lib/protocol/{changes,prosperoMarkdown}.ts`, `frontend/components/protocol/{ChangeList,SaveDialog}.tsx`
- Modify: `frontend/lib/copy/protocol.ts`
- Test: `frontend/lib/protocol/{changes,prosperoMarkdown}.test.ts`, `frontend/components/protocol/__tests__/SaveDialog.test.tsx`

**Interfaces:**
- Consumes: `readValue`, `sameValue`, `applyEdits`, `fieldLabel`, `PROTOCOL_FIELDS`, `ProtocolDocumentApi` (`save`, `discard`).
- Produces:

```ts
export interface FieldChange { key: ProtocolFieldKey; before: FieldValue; after: FieldValue }
export function diffDocuments(before: ProtocolDocument, after: ProtocolDocument): FieldChange[];   // page order
export function removesExclusion(before: ProtocolDocument, after: ProtocolDocument): boolean;
export function prosperoMarkdown(document: ProtocolDocument, labels: Record<string, string>, projectName: string): string;
export function protocolFilename(projectName: string): string;
<ChangeList changes={FieldChange[]} labels={Record<string, string>} />
<SaveDialog doc={ProtocolDocumentApi} open onOpenChange />
```

- [ ] **Step 1: Write the failing tests**

```ts
// changes.test.ts
it('lists the changed fields in page order', ...)
it('notices an exclusion removed or reworded, not one added or moved to another element', ...)

// prosperoMarkdown.test.ts
it('exports every field of the protocol', ...)
  // document of sampleValue for all keys but picots_enabled (a setting, not protocol text): each value, or its label, is in the text
it('keeps the PROSPERO section order and falls back to the project name', ...)
  // '## 1. Overview / Background' … '## 6. Team, Funding & Admin'; '| Pilot work | Completed |'; '_Not specified_'

// SaveDialog.test.tsx
it('shows removed and added text, not by colour alone', ...)            // <del>/<ins> with sr-only "Removed" / "Added"
it('sends the optional note and closes when saved', ...)
it('adds the exclusion notice only once screening has begun, with no number in it', ...)
  // screening_began_at set and an exclusion removed: the exact sentence; not.toMatch(/\d/); null: absent
it('stays open with the edits when the save fails', ...)                // toast.error, same changes listed
it('closes on a clash or a refused field, so the page can show it', ...)
it('refuses a note over 500 characters by name, without cutting it', ...)
it('discards every edit when asked', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/components/protocol/__tests__/SaveDialog.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Lists compare by text: items gone, items new. The stage lists the phases that moved ("Screening: Not started to Started"); a yes/no shows Yes or No; review type and status show their labels. `removesExclusion` compares the union of all exclusion lists. The Markdown is today's `formatProsperoMarkdown` moved over the new document with the same headings and order (the old file goes in Task 7); it exports what is on screen, unsaved edits included, as today. `SaveDialog` is `size="md"`: title "Save changes", the `ChangeList`, one field "What changed?" marked optional (its own small react-hook-form with `z.string().max(500)`), "Discard edits" far left, Cancel, Save.
- [ ] **Step 4: Run** Step 2 again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): save with a summary of what changed; export from the new read`

---

### Task 6: Versions: read, compare, restore

**Files:**
- Create: `frontend/lib/protocol/versionGroups.ts`, `frontend/hooks/protocol/useProtocolVersions.ts`, `frontend/components/protocol/VersionsDialog.tsx`
- Modify: `frontend/lib/copy/protocol.ts`
- Test: `frontend/lib/protocol/versionGroups.test.ts`, `frontend/components/protocol/__tests__/VersionsDialog.test.tsx` (MSW)

**Interfaces:**
- Consumes: `fetchProtocolVersions(projectId, before)`, `fetchProtocolVersion(projectId, number)`, `protocolKeys.versions/version`, `doc.restore(number)`, `diffDocuments`, `removesExclusion`, `ChangeList`, `useProtocolFact`, `isDirty`, `formatTimestamp` (`lib/format-date.ts`).
- Produces:

```ts
export type VersionEntry =
  | { kind: 'version'; version: ProtocolVersionRead }
  | { kind: 'agent-group'; versions: ProtocolVersionRead[] }     // two or more, newest first
  | { kind: 'screening-began'; at: string };
export function versionEntries(items: ProtocolVersionRead[], screeningBeganAt: string | null, isComplete: boolean): VersionEntry[];
export function useProtocolVersions(projectId: string, enabled: boolean);   // useInfiniteQuery over next_before
export function useProtocolVersion(projectId: string, number: number | null);
<VersionsDialog doc={ProtocolDocumentApi} open onOpenChange />
```

- [ ] **Step 1: Write the failing tests**

```ts
// versionGroups.test.ts
it('groups writes of one connection at most ten minutes apart', ...)
  // same connection 0, 4 and 13 minutes: one group of 3; 0 and 11: two entries;
  // another connection or a person's edit in between: no group
it('gives the same groups whatever page they arrived in', ...)
it('puts the start of screening between the versions around it and splits a group there', ...)
it('puts it last only when the whole history is loaded', ...)

// VersionsDialog.test.tsx
it('words every origin as what happened, never as approval', ...)
  // the six texts of Global Constraints, the agent's name shown as plain text, no /approv/i in the dialog
it('names an author who left and says so; an unknown author is unknown', ...)
it('shows what the chosen version changed', ...)
it('opens a group to its single writes', ...)               // aria-expanded
it('loads older versions on demand', ...)
it('the list: loading, failed with retry, and none yet each say so', ...)
it('the comparison: loading is a skeleton, a failure offers a retry, the list stays usable', ...)
it('a version that is not found says so and reloads the list', ...)      // detail 404
it('Restore is not offered until the version has loaded', ...)          // loading, failed and 404
it('a restore that fails keeps the summary open and says so', ...)      // 404 or network: toast, nothing changed
it('shows what restoring would change now, and says when the AI switch comes back', ...)
it('does not offer to restore what is already current', ...)
it('a member who is not a manager cannot restore', ...)
it('with unsaved edits, restoring is off and says why', ...)
it('a restore refused because someone saved returns to the list and says so', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol/versionGroups.test.ts frontend/components/protocol/__tests__/VersionsDialog.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** `Dialog size="lg"`, `min-h-[50dvh]` body, its own container: list left, comparison right from `@[40rem]`, stacked below it. A row shows number, origin, author, time and note; the chosen one uses the recorded-choice look of `frontend-ux` § 4.5. The divider reads "Screening began {date}". The newest version is chosen on open. The list and the detail are two reads with their own states: while the detail loads, fails ("Could not load this version.", retry) or is a 404 ("This version was not found.", the list refetches), the pane shows that and no Restore. The comparison comes from the detail's `changes`; version 1 reads "The protocol as it was stored." "Restore v3" opens the second view: `ChangeList` from the page's current document to the version's, "Sending to the AI will be turned on/off." when the switch differs, the exclusion notice by the same rule as the save, Cancel, Restore. It is not offered when that difference is empty. After a restore: toast "Restored v3 as a new version" and close.
- [ ] **Step 4: Run** Step 2 again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): versions with comparison and restore`

---

### Task 7: The page, the start box, and the old screen out

**Files:**
- Create: `frontend/components/protocol/{ProtocolPage,ProtocolBody,ProtocolStartBox,ProtocolNotices,ProtocolHeaderActions}.tsx`, `frontend/lib/protocol/sectionParam.ts`, `frontend/lib/copy/protocolStart.ts`
- Modify: `frontend/components/protocol/ProtocolDocument.tsx` (reads `?section=`), `frontend/pages/ProjectView.tsx`, `frontend/hooks/useProjectSettings.ts`, `frontend/services/projectSettingsService.ts`, `frontend/components/project/ProjectSettings.tsx`, `frontend/lib/query-keys/project.ts`, `frontend/lib/copy/{index,project,protocol}.ts`, `frontend/components/settings/{TagInput.tsx,TagInput.test.tsx}`, `.agents/skills/frontend-development/SKILL.md`
- Delete: `frontend/components/project/{ProjectProtocol,PicotsPane}.tsx`, `frontend/components/project/protocol/`, `frontend/components/project/settings/{ReviewQuestionSection,PICOTSItemEditor}.tsx`, `PICOTSItemEditor.test.tsx` beside it, `frontend/hooks/project/useAiContext.ts`, `frontend/services/aiContextService.ts`, `frontend/lib/copy/aiContext.ts`, `frontend/test/components/{ProjectProtocol,PicotsPane,ReviewQuestionSection}.test.tsx`
- Test: new `frontend/components/protocol/__tests__/ProtocolPage.test.tsx` (MSW, `HeaderActionsProvider` with a slot probe, `MemoryRouter`), new `frontend/lib/protocol/sectionParam.test.ts`, new `frontend/test/pages/ProjectView.protocol.test.tsx`; `frontend/test/hooks/useProjectSettings.test.tsx`, `frontend/test/services/projectSettingsService.test.ts`, `frontend/test/components/ProjectSettings.sections.test.tsx`

**Interfaces:**
- Consumes: everything Tasks 2 to 6 produce.
- Produces:

```ts
<ProtocolPage projectId projectName />           // read states, then useProtocolDocument and assembly; ProjectView mounts it with key={projectId}
<ProtocolBody doc={ProtocolDocumentApi} />       // start box while isStarting, else ProtocolDocument
<ProtocolStartBox doc />
<ProtocolNotices doc />                          // read-only note, clash banner, refused fields
<ProtocolHeaderActions doc projectName />        // owns the save and versions dialogs
// in ProtocolHeaderActions.tsx: one list drawn twice, as buttons and as the phone menu
interface HeaderAction { id: string; label: string; icon: LucideIcon; onSelect: () => void }
export function sectionOfParam(value: string | null): ProtocolSectionId | null;
export const PARAM_OF_SECTION: Record<ProtocolSectionId, string>;
```

| `?section=` | Heading |
|---|---|
| `overview`, `details` | Research question |
| `question`, `eligibility` | Eligibility |
| `searches` / `methods` | Searches / Methods |
| `timeline`, `admin`, `registration` | Registration |
| none, unknown | no scroll |

  `PARAM_OF_SECTION` writes `overview`, `eligibility`, `searches`, `methods`, `registration`. Never write `question`: it means Eligibility in links that exist today.

- [ ] **Step 1: Write the failing tests**

```tsx
// ProtocolPage.test.tsx
it.each(TABLE)('?section=%s lands on %s', ...)              // the heading's section holds focus once the read arrived
it('loading is a skeleton; a failed read offers a retry', ...)
it('says why a member who is not a manager cannot edit', ...)
it('the start box shows to a manager only while the protocol is empty', ...)
  // a reviewer gets the empty document; a filled protocol never shows it
it('Fill it in myself opens the document with what was typed as the review question', ...)
  // it is an unsaved edit: Save appears in the header; the review question has focus
it('the start box fills in an example and refuses more than 4,000 characters by name', ...)
it('names the field that clashed and offers Load latest and Keep mine', ...)
  // role="alert" with 'Funding'; Save is disabled until one is chosen; another edited field keeps its text
it('Load latest shows their text and keeps the other edit', ...)       // clicked
it('Keep mine saves mine and the banner goes', ...)                    // clicked
it('a failed Load latest says so and keeps the banner and the edits', ...)   // toast.error
it('Save with a field past its limit goes to that field and opens no dialog', ...)
it('goes to the first refused field after a 422', ...)
it('Save appears only with edits and only for a manager', ...)
it('the header says how many are left and goes to the first', ...)   // '5 left'; at zero 'Nothing missing', no button
it('copies and exports the text on screen', ...)                      // toast from protocol.copiedSuccess
it('leaving with unsaved edits asks; another section of the page does not', ...)

// ProjectView.protocol.test.tsx
it('another project starts clean', ...)
  // edit in p1, open p2 from the switcher path, confirm leaving: p2's title is shown, no Save, no text of p1; its first save sends p2's base_version

// useProjectSettings.test.tsx: keep the cases on name and description; delete those on protocol columns; assert only projectsListKey is invalidated
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol frontend/lib/protocol frontend/test/hooks/useProjectSettings.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Build the page.**
  - An effect scrolls once the document is on screen and again when the param changes. An outline click scrolls and writes the param with `replace`. Both live in `ProtocolDocument`, which reads the param from the URL itself; the start box ignores it.
  - `useLeaveGuard(dirty, stays)`: `stays(to)` is true for the same project path whose tab resolves to `protocol`.
  - Start box: `h2` "What do you want to find out?", "Write a question or an idea. You can change everything after.", a large `Textarea` (its own react-hook-form with `z.string().max(4000)`), two example buttons that fill it, and "Fill it in myself". Over the limit: "The review question holds 4,000 characters. You have {{n}}." and the button is off. Examples: "In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?" and "What is the diagnostic accuracy of AI-assisted mammography compared with a radiologist reading alone?"
  - Clash banner: "Someone else changed these fields since you opened the page:" with the labels, then the two buttons. A failed Load latest: "Could not load the latest text. Your edits are kept." The copy moves to `protocol`; `project.stale*` stays for Configuration.
  - Header: left to right the missing total (ghost), Copy for PROSPERO, Export .md, Versions ("Versions, v3"), Save (`shrink-0`; it calls `doc.validate()` first, and goes to the first field in error instead of opening the dialog). Below `@[48rem]/headerbar` the middle three fold into one "More actions" `DropdownMenu`; only one of the two forms is displayed. While the start box shows: only Versions, and only when a version exists.
- [ ] **Step 4: Delete the old path.** Remove the files listed, `projectKeys.aiContext` and the `aiContext` namespace. `DETAIL_KEYS` becomes `name`, `description`; `toDetailsFields` and its narrowing helpers go, and `STALE_FIELD_LABELS` loses `review_keywords`. `staleValuesOf` stays (Configuration). `TagInput` loses `variant`, `listVariant`, `LIST_ITEM_TINT` and the list markup with their tests: chips are its one look now, and its header comment names the protocol page as its user. In the frontend-development skill, § Data path, the reference pair becomes `services/protocolService.ts` (`fetchProtocol`) with `hooks/protocol/useProtocolDocument.ts` (`useProtocolRead`). Then run `python3 scripts/fitness/check_copy_keys.py` and delete every key it reports in `project.ts`, `protocol.ts` and `layout.ts`; `npm run typecheck` proves none was live. The `review` and `review-question` redirects of `ProjectSettings` stay.
- [ ] **Step 5: Run** `npm run typecheck && npm run lint && npm run test:run && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_ui_primitives.py && npm run build`. Expected: all green, zero findings.
- [ ] **Step 6: Commit** `feat(protocol): the protocol page replaces the six tabs`

---

### Task 8: Remove the `/ai-context` REST pair

**Files:**
- Delete: `backend/app/api/v1/endpoints/ai_context.py`, `backend/tests/unit/test_ai_context_endpoints_unit.py`
- Rename and rewrite: `backend/tests/integration/test_ai_context_endpoints.py` → `test_ai_context_service.py`
- Modify: `backend/app/api/v1/router.py`, `backend/app/schemas/{project_ai_context,project_details}.py`, `backend/app/services/project_ai_context.py`, `backend/app/api/v1/endpoints/project_protocol.py` (docstring), `backend/app/api/mcp/tools/review_question.py`, `backend/tests/integration/{test_protocol_version_cut,test_protocol_page_read,test_protocol_page_save,test_project_protocol_revision,test_project_settings_writer_concurrency,test_run_review_question_pin}.py`, `backend/tests/integration/mcp/test_mcp_get_extractions.py`, `frontend/types/api/*` (generated)

**Interfaces:**
- Consumes: nothing calls the routes after Task 7. Prove it first: `grep -rn "ai-context" "$WT/frontend" "$WT/backend/app" "$WT/scripts" --include='*.ts' --include='*.tsx' --include='*.py' --include='*.sh'` lists only the files above.
- Produces: `get_ai_context` stays as it is. `set_ai_context(db, project_id, *, slot_updates: dict[str, dict[str, Any]] | None, picots_enabled: bool | None, expected_revision: int) -> dict[str, Any]`: the whole-question `picots`, `eligibility_criteria`, `study_design` and the mutual-exclusion error go. Its one caller, the MCP tool, already passes exactly the rest. `ProjectAiContextRead` and `ProjectAiContextUpdate` go; `PicotsSlots`, `PicotsSlot`, `EligibilityCriteriaRead` and `StudyDesignRead` stay.

- [ ] **Step 1: Write the failing test** in `test_protocol_page_save.py`, and move the coverage that would be lost

```python
@pytest.mark.parametrize("method", ["get", "put"])
async def test_the_old_question_route_is_gone(method, db_session):
    # as a manager, /api/v1/projects/{id}/ai-context -> 404

async def test_an_over_bound_slot_is_422(db_session):
    # PATCH /protocol with a 2,001-character population description; error.details.errors[0]["loc"]
    # == ["body", "fields", "picots", "population", "description"]; no version is made
```

  The second pins the `loc` the page maps to a field; it passes at once. The first is the red one. The narrowed signature is proved by `rg "picots=|eligibility_criteria=|study_design="` finding no call of `set_ai_context` with them, and by mypy.

- [ ] **Step 2: Run** `PYTEST tests/integration/test_protocol_page_save.py -k "old_question_route or over_bound" -q`. Expected: 2 failed (200 or 422 instead of 404), 1 passed.
- [ ] **Step 3: Remove the routes and move the tests.** In `test_ai_context_service.py` keep, as direct calls of `set_ai_context` / `get_ai_context` / `build_review_question`: labels by review type, the flat legacy timing, the switch round trip and its silence, switch-only writes keeping the question, a slot write keeping the other slots, sibling settings keys, the stale and matching `expected_revision` (`StaleProtocolRevisionError` carries the current revision and nothing is written), the legacy over-bound read, eligibility and designs in the preview. Eligibility and design rows are written there with `update_details` or raw SQL. In every other listed test, a call with `picots={...}` becomes `slot_updates={...}` (seed the row first where the test relied on replacing it whole) and passes the live `protocol_revision`, read just before; the races stay valid because their other writer does not move the counter. Drop the cases about roles, outsiders, 422 and the omitted revision: `test_protocol_page_save.py` and `test_protocol_page_read.py` hold them for the route that replaced it. In `test_protocol_version_cut.py`, `_put` becomes a helper that runs `versioned_write(..., write=lambda: set_ai_context(...))`; rename `test_each_rest_surface_makes_one_version` to `test_each_writer_makes_one_version`. In `test_protocol_page_read.py` compare labels and preview with `get_ai_context(db, pid)`. Docstrings no longer name `PUT /ai-context`.
- [ ] **Step 4: Run** `npm run generate:api-types && npm run typecheck`, then `PYTEST tests -q` in the background and `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`. Expected: green; the baseline is unchanged or smaller; the known local-only failures in the `versions` ledger do not count.
- [ ] **Step 5: Commit** `refactor(protocol): remove the ai-context routes nothing calls`

---

### Task 9: In the browser, documented, every gate

**Files:**
- Create: `frontend/e2e/flows/protocol.ui.e2e.ts`
- Modify: `docs/ROADMAP.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md` (§4), `docs/superpowers/design-system/sidebar-and-panels.md`, `.agents/skills/frontend-ux/SKILL.md`

**Interfaces:** consumes the finished page. The file name puts the flow in the `local-ui` project; `playwright.config.ts` does not change. **No existing e2e spec changes:** none opens the Protocol tab, and "Protocol" is still a rail button of that name. `projects.e2e.ts` and `screening.ui.e2e.ts` run as regression.

- [ ] **Step 1: Write the flow.** Each test makes its own project through "New Project" and deletes it at the end with `adminDelete`, as `projects.e2e.ts` does.

```ts
test('from a question to a saved protocol, by keyboard alone', ...)
  // G P; type a question; Fill it in myself; Tab to the title, type; Save; note; the header count drops;
  // Versions lists "Edited" above "Starting point"
test('two windows: the clash names the field and the other edit survives', ...)
  // two contexts, same user; A saves the title; B edited title and condition; Keep mine; reload shows B's title and condition
test('restore brings back an earlier text as a new version', ...)
test('leaving with unsaved edits asks from the rail, the shortcut and a reload', ...)
  // page.on('dialog') for the reload
test('old links land on their heading', ...)              // ?section=question, admin
test('a phone: one column, no sideways scroll, 44px targets', ...)
  // context {viewport: {width: 360, height: 740}, isMobile: true, hasTouch: true}: documentElement.scrollWidth <= innerWidth on the
  // start box, the document and the open versions dialog; every visible button's hit box >= 44 (count the ::after box of ui/touch.ts);
  // "More actions" holds Copy, Export and Versions; Save and the total stay in the bar; the drawer asks before leaving
test('axe is clean in light and dark', ...)
  // start box, document, save dialog, versions dialog; tags as in extraction-review-workspace.ui.e2e.ts; wait for colour transitions
```

- [ ] **Step 2: Run it against this worktree's servers.** Copy the root `.env` and `backend/.env` from the main checkout, start backend and Vite from `$WT` on free ports, set `E2E_API_URL` and `E2E_FRONTEND_URL`, then `npx playwright test frontend/e2e/flows/protocol.ui.e2e.ts --project=local-ui`. Break one case on purpose first (clash: expect A's title) to see it fail. Fix what the flow finds in the owning component, with a unit test when jsdom can see it. Then run `projects.e2e.ts` and `screening.ui.e2e.ts` in `local-ui`. Stop only the servers you started.
- [ ] **Step 3: Look at it.** Run the `design-review` skill on `?tab=protocol` at 1440 and 360, light and dark: start box, filled document, clash banner, both dialogs. Fix what breaks `frontend-ux`.
- [ ] **Step 4: Update the docs.**
  - `docs/ROADMAP.md`: split "Protocol document import and revision diff" into the import (open) and versions with comparison and restore (shipped with this slice); the current-Protocol sentence describes one page.
  - The 2026-12-20 roadmap design: the 2026-12-22 design §6.1 supersedes "No accordion sidebar and no new top-level rail entry" (§2, for the always-open planning group only) and "gains no accordion" (§4); the Protocol row of the §4 table reads "one page; `?section=` scrolls to a heading". "Protocol keeps `?section=`" stays true.
  - `sidebar-and-panels.md`: a nested group is a label, always open, never a button; its children are nav items; the active child carries the active state.
  - `frontend-ux`: § 9 rule 10 and § 10 name `ProtocolDocument` in place of `ProjectProtocol`; § 10.2 names `status` and `current`; one new rule under § 9: a document page puts the label above the field, its question as the placeholder, and rarely used empty fields behind "More details".
  - Set `last_reviewed` in each file that has it.
- [ ] **Step 5: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build
npx knip --no-tag-hints && npx knip --production --no-tag-hints
bash scripts/fitness/run_all.sh && bash scripts/docs/check-frontmatter.sh
npx -y cspell@8.17.5 --config .github/cspell.json docs/ROADMAP.md docs/superpowers/design-system/sidebar-and-panels.md
npm run generate:api-types && git diff --exit-code frontend/types/api
```

  Expected: all green, no diff.
- [ ] **Step 6: Commit** `test(protocol): the page in the browser; docs for one-page protocol`

---

## Spec section 9 → tests

Files: `Doc` = `ProtocolDocument.test.tsx`, `Page` = `ProtocolPage.test.tsx`, `Save` = `SaveDialog.test.tsx`, `Vers` = `VersionsDialog.test.tsx`, `Hook` = `useProtocolDocument.test.tsx`, `Guard` = `useLeaveGuard.test.tsx`, `E2E` = `protocol.ui.e2e.ts`.

| Must be shown | Test |
|---|---|
| Every field of 6.4 loads | `Doc`: "%s shows its stored value and takes an edit" (67 cases) |
| … saves | `fields.test.ts`: "round-trips every field through applyEdits, editsOf and readValue", "nests only the edited leaves and sends the stage whole"; `Hook`: "sends only the edited leaves with the base of the read" |
| … exports | `prosperoMarkdown.test.ts`: "exports every field of the protocol" (the AI switch is a setting) |
| Outline and Overview agree on what is missing | `test_protocol_page_read.py::test_the_page_and_the_overview_agree_on_what_is_missing`; `Doc`: "the outline says Done or how many are left, and follows unsaved edits" |
| Three-keyword rule | `test_protocol_needs.py::test_three_keywords_are_needed`; `fields.test.ts`: "counts a needed field emptied or filled before saving" |
| Every `?section=` value lands on its heading | `Page`: "?section=%s lands on %s"; `E2E`: "old links land on their heading" |
| Rail active state | `sidebarConfig.test.ts`: "marks the child, never the group, as active" |
| Leave guard on each exit | `Guard`: "%s asks before leaving unsaved edits" (ten exits), "%s asks before the session ends", "asks the browser before a reload only while there are unsaved edits"; `E2E`: "leaving with unsaved edits asks…" |
| 6.9 Document: loading, load error | `Page`: "loading is a skeleton; a failed read offers a retry" |
| … project missing or not yours | existing `ProjectView.states.test.tsx` |
| … read-only, saying why | `Page`: "says why a member who is not a manager cannot edit"; `Doc`: "a member who is not a manager reads every field and changes none" |
| … refused or offline, edits kept | `Hook`: "an over-long edit is refused before any request, on its field", "puts a refusal only the server knows on its field and keeps the edits", "offline: fails, keeps the edits, invalidates nothing"; `Save`: "stays open with the edits when the save fails" |
| … over the AI limit | `Doc`: "shows the AI text as last saved, and warns at the limit" |
| 6.9 Start box, without AI | `Page`: "Fill it in myself opens the document…", "the start box fills in an example and refuses more than 4,000 characters by name" |
| 6.9 Versions: loading, error, none, pages | `Vers`: "the list: loading, failed with retry, and none yet each say so", "loads older versions on demand"; one version: "the comparison: loading is a skeleton…", "a version that is not found says so…", "Restore is not offered until the version has loaded" |
| … author gone, already current, refused | `Vers`: "names an author who left…", "does not offer to restore what is already current", "a restore refused because someone saved…" |
| 6.9 phone header | `E2E`: "a phone: one column, no sideways scroll, 44px targets" |
| Clash names the field and keeps other edits | `Page`: "names the field that clashed…", "Load latest shows their text…", "Keep mine saves mine…"; `Hook`: "Keep mine resends…", "a second clash keeps the first answer", "Load latest takes theirs…"; `ledger.test.ts`: "after a save, a field someone else changed meanwhile becomes a clash", "after Load latest, another field someone changed becomes a clash too"; `E2E`: "two windows…" |
| Versions compare and restore | `Vers`: "shows what the chosen version changed", "shows what restoring would change now…"; `E2E`: "restore brings back an earlier text as a new version" |
| Agent grouping | `versionGroups.test.ts`: "groups writes of one connection at most ten minutes apart"; `Vers`: "opens a group to its single writes" |
| Where screening began (6.7) | `versionGroups.test.ts`: "puts the start of screening between the versions around it and splits a group there" |
| No origin says "approved" | `Vers`: "words every origin as what happened, never as approval" |
| The exclusion notice carries no number | `Save`: "adds the exclusion notice only once screening has begun, with no number in it" |
| Every view that shows the protocol refreshes (7) | `Hook`: "a save and a restore refresh every view that shows the protocol" |
| UI: 360 px, 44 px | `E2E`: "a phone: one column, no sideways scroll, 44px targets" |
| UI: keyboard alone | `E2E`: "from a question to a saved protocol, by keyboard alone" |
| UI: contrast in light and dark, axe clean | `E2E`: "axe is clean in light and dark"; existing `tokens.contrast.test.ts` |
