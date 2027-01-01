---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Protocol ideation, slice `start` Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1155.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "New project" asks "What do you want to find out?", and one submit takes a rough idea to a running AI draft. The same dialog also opens the empty document by hand, or goes to Articles for a person who already has records.

**Architecture:** The dialog keeps its text in the existing start-text store, under a key for the project that does not exist yet. `useCreateProject` creates the project, moves the text to the project's own key, and notes there, in memory, what its page must do on arrival: draft, or open by hand. The Protocol page takes that note exactly once, and leaving that page's address first drops it. Every refusal then goes through the start box as it is today.

**Tech Stack:** React 19 (React Compiler), TanStack Query, Zustand, react-hook-form + Zod, Radix/shadcn, Vitest + MSW, Playwright + axe. No backend change, no migration, no new request.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`: section 4.1; the "New project" row of 4.8; the `start` and "each with a page" rows of section 8; anti-goals and roles of section 2; "Releases" of section 6. That file is not on this branch yet (it is in the `protocol-ideation` worktree), so this is a path and not a link. Not here: the question step, new review types, the review type sent at creation, final and Word.

## Global Constraints

- **Seat.** Read `$WT/.claude/agents/ship-implementer-frontend.md` first and work by it. Create your report file before step 1. Load the skills it lists; Tasks 3 and 4 also load `frontend-ux`. Where that file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`, branch `feat/protocol-start`. Absolute paths, `pwd` first, change files only there. Frontend tooling runs from the repo root (`$WT`), never from `frontend/`. Never push.
- **Red first, per behaviour.** Each test named here is written and seen failing, for the stated reason, before the code that makes it pass.
- **A red run must run.** Before it, add the signatures the task names with the body `throw new Error('todo')`, so each test fails by itself. An import error proves nothing. Look at any test that passes against the stub.
- **No lost text.** Nothing overwrites, cuts or drops what a person typed or pasted without showing it.
- **The text stays in memory.** It is never written to storage, an address, a history entry, a log line or an error message.
- **No start without a current press.** The text goes to the AI only for a press nobody has taken back since (by another choice, another text, or leaving), and never under another account.
- **React Compiler panics on every bail-out.** No `try/finally` and no `throw` inside `try` in components or hooks; no `form.watch()`; no ref read or written during render. An effect that must follow only one value omits the others with a short comment, as `ProtocolBody.tsx` does.
- **Data path:** component → hook → service. Services return `ErrorResult` and never toast. Query keys come from the factories.
- **Copy.** English only, all in `frontend/lib/copy`, new copy in a file of its own, read with quoted literal keys (never assembled). No copy says that no review exists, or that anybody checked, verified or approved something.
- **Colour stays minimal** and is never the only cue. One filled button per dialog step.
- **Nothing unused ships.** The copy-key ratchet and knip in both modes show zero new findings. One exception: `setArrival` and `NEW_PROJECT` wait for their production caller from Task 1 to Task 2; from the end of Task 2 both modes are at zero.
- **No real AI model call.** MSW in Vitest, `page.route` in Playwright. No model name in code or commits.
- **Secrets.** Never print any `.env`. E2E signs in only through the repo's fixtures; never type credentials.
- **Database.** The local Supabase database is shared: never reset it. A test removes what it made.
- **Fitness.** Run single scripts, `uv --directory backend run python ../scripts/fitness/check_<name>.py`, never `run_all.sh`.
- **Not yours:** `frontend/components/layout/sidebarConfig.ts`, `frontend/components/articles/ImportMenu.tsx`, `docs/ROADMAP.md`, everything under `backend/`.
- Before each commit: `npm run typecheck && npm run lint`. Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **The start sent on arrival is refused with 429** → the text and the reason show, and "Draft my protocol" works again. A start sent before the first state read answers would cancel that read and leave the button off for good. Test: Task 1, "too many requests: … the button is on again".
2. **The project list fails to load while the dialog is open** → the dialog and its text stay. Today `Dashboard` returns early without the dialog. Test: Task 3, "a list read that is isError keeps the dialog and its text".
3. **A second click between the answer and the landing** → one project. Today the buttons come back on while the list reloads. Test: Task 2, "a second call before the landing creates nothing".
4. **A start that waits outlives its press** ("Fill it in myself" while the first read is pending, the page left before it opened, Back while its code loads, "Keep editing") → nothing is sent, then or on a later visit. Tests: Task 1, "pressed while the first read is pending…" and `arrivalNote.test.tsx`; Task 3, "…Keep editing leaves the text…".
5. **An agent filled the protocol before the page opened, or another account took over the tab** → no start, the stored answer is not replaced, the text is still held; for the other account text and note are gone, also in an open dialog. Tests: Task 1, "a protocol written meanwhile…"; Task 3, "another account takes over the tab…".

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | The dialog's text lives in the start-text store under a reserved key, `NEW_PROJECT` | It then survives a closed dialog and a failed list read, both entry points share it, and it has today's warnings (closing the tab, signing out) and today's clearing on a change of account | Somebody who closes the dialog with text in it is asked when closing the tab. They empty the box to stop that |
| R2 | "Start at once" is one note in the same store, taken once: `setArrival` / `takeArrival`. Not router state, not a query parameter | Router state survives a reload while the text does not, and Back would bring it again. A parameter could be shared | A reload before the start loses both, after the browser's own question |
| R3 | The start is sent when the first state read has settled, whether it worked or failed | Same condition as the button; see Review Focus 1 | About one read's time before the wait line shows (up to two tries when offline) |
| R4 | It is sent also when that read already names an engine problem | The server then answers 409 or 429, and today's code shows one sentence and moves the focus to it | One request that could be saved |
| R5 | A change to the text drops the note, and so does opening the document by hand | Nobody wants a half-changed text sent, or a start they turned down | The person presses the button themselves |
| R6 | The dialog says nothing about the engine and asks nothing: only "Your text goes to the AI service that writes the draft." | The state read exists only per project (`useProtocolDraft(projectId, …)`), and the spec asks for no new request | A person without an engine learns it one screen later, with the text there |
| R7 | "I already have records" also takes along an idea typed before it, as text waiting in the new project's start box | A text a person wrote is never lost (section 2) | One warning on closing the tab |
| R8 | Three actions and no Cancel. X, Escape and a click outside close | The dialog has three ways on; a fourth button would not fit 360 px. Task 3 writes the exception into `frontend-ux` | One button to add, one sentence to remove |
| R9 | The name counts at most 80 UTF-16 units and at least 3 visible characters | The column has no limit (`character varying`), the dialog's own limit is 100. Units are never fewer than characters, so 80 holds by any count | None known |
| R10 | Emptied or blank text with "Fill it in myself" is allowed: the project is "Untitled review" | The start box allows it today | Projects with the same name; Configuration renames |
| R11 | No automatic retry of a creation, and no idempotency key. A failure also reloads the project list | The function takes no key, and this slice changes no backend. If only the answer was lost, the project shows up in the list | As today, a second press after a lost answer makes a second project |
| R12 | Over 4,000 characters, "Fill it in myself" opens the document with an empty review question and leaves the text where it is held: the existing notice then says "Your text is kept." with "Copy it" | No new screen and no new copy | Low |
| R13 | The line of each review type shows in the open list and under the chosen type | It helps before the choice and after it | Remove one of the two |
| R14 | `badge` and `description` of `REVIEW_TYPES` go; a copy key replaces them | Nothing reads them (all four users read `.label`), and the lines are copy | None |
| R15 | The note lives only while the address is that project's Protocol page: `LeaveGuardDialog`, mounted once above every route, drops it at any other address and on Back or Forward | It is the one component that sees every address, the run pages included, and it outlives the page's skeleton. A clean-up in the project page would miss a person who leaves while that page's code still loads | One effect per address change and one listener. Also dropped by opening another section of the same project first: the person then presses the button themselves |
| R16 | The dialog itself says where the focus goes when it closes | Radix gives it back to a `DialogTrigger` only, and this dialog has none: today every close leaves it on `<body>` | One prop to remove |

**What the API must be:** any. The page sends no new field and reads no new key, so an older API behaves the same and there is nothing to announce (section 6).

## What happens when

| When | Then |
|---|---|
| Draft pressed with nothing typed | "Write something first." on the box, focus in it, nothing created |
| More than 60,000 characters | The existing limit sentence with the count; Draft is off; "Fill it in myself" and "I already have records" stay on; nothing is cut |
| Creating | Every button off, the text read-only, "Creating your project…". Closing is allowed; the creation goes on |
| Creation failed | Today's toast. The dialog stays with the text and the focus returns to the field. If it was closed, the text is there when it opens again |
| Created, draft accepted | Protocol opens, then the wait line with the focus on it. The text leaves the browser |
| Created; no engine, limit, no worker, offline, or too many requests | Protocol opens on the start box with the text and today's sentence. Nothing is sent again by itself |
| Offline before the page could read the protocol | Today's load error with its retry; the text is held, and the start goes out once, after the retry |
| Left before the Protocol page took the note (Back, a link, another section) | Nothing starts, then or later. The text waits in the start box |
| "Fill it in myself" pressed while the first read is pending | The document opens and the start is off for good, also over 4,000 characters |
| Unsaved edits on the page the person was on (sidebar) | Today's question. "Leave": the landing, and the draft starts. "Keep editing": the project exists with the text in it, nothing starts, and the focus is on the switcher |
| Back, then forward to the page | Nothing is sent a second time |
| Somebody else wrote in the protocol before the page opened | Their text stays; mine shows in the kept-text notice; nothing is sent |
| Another account takes over the tab | Text and note are gone, in an open dialog too. A project still being created then opens nothing and takes no text |
| The tab was opened before a deploy and the page's code is gone | The existing reload runs; the browser asks first, because text is held |

## File Structure

**New:** `frontend/lib/projectName.ts` (+ test), `frontend/lib/copy/newProject.ts`, `frontend/lib/copy/reviewTypes.ts`, `frontend/components/protocol/startQuestion.ts` (the rule both boxes share), `frontend/test/hooks/useCreateProject.test.tsx`, `frontend/components/protocol/__tests__/ProtocolArrival.test.tsx`, `frontend/test/arrivalNote.test.tsx`, `frontend/e2e/_fixtures/new-project.ts`.

**Changed:** `frontend/stores/protocolStartText.ts`, `frontend/hooks/protocol/useProtocolDocument.ts`, `frontend/hooks/useCreateProject.ts`, `frontend/services/projectsService.ts`, `frontend/lib/protocol/rules.ts`, `frontend/types/project.ts`, `frontend/lib/copy/{index,project}.ts`, `frontend/components/protocol/{ProtocolStartBox,ProtocolNotices,ProtocolField}.tsx`, `frontend/components/protocol/draftCopy.ts`, `frontend/components/project/AddProjectDialog.tsx`, `frontend/components/ui/select.tsx`, `frontend/components/layout/{LeaveGuardDialog,SidebarHeader,MobileSidebar}.tsx`, `frontend/pages/Dashboard.tsx`, their tests, five e2e flows, `frontend/e2e/README.md`, one sentence each in the stage 1 design and in `.agents/skills/frontend-ux/SKILL.md`.

**Overlap:** none with slice `facts` (backend) and none with the search session.

---

### Task 1: The Protocol page acts on arrival

Work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`.

**Files:**
- Modify: `frontend/stores/protocolStartText.ts`, `frontend/hooks/protocol/useProtocolDocument.ts`, `frontend/components/protocol/ProtocolStartBox.tsx`, `frontend/components/protocol/ProtocolNotices.tsx`, `frontend/components/protocol/draftCopy.ts`, `frontend/lib/protocol/rules.ts`, `frontend/components/layout/LeaveGuardDialog.tsx`
- Create: `frontend/components/protocol/__tests__/ProtocolArrival.test.tsx`, `frontend/test/arrivalNote.test.tsx`
- Test, changed: `ProtocolStartBox.test.tsx:123-133`, `ProtocolPage.test.tsx:214-225`, `ProtocolDraft.sequences.test.tsx:438-448`, `protocolSidebar.test.tsx` (all in `frontend/components/protocol/__tests__/`), `frontend/test/AuthContext.startText.test.tsx`

**What is there:**
- The store holds `texts` by project id, in memory. `set` with blank text drops the entry; `clearAllStartText()` runs on every change of account.
- `ProtocolStartBox` owns `draft = useProtocolDraft(…)` (the state read) and `start = useStartDraft(…)`, which sends the held text. After any POST, `sendDraft` cancels a state read still on its way; on a plain refusal it does not read again. So a start sent before the first read has answered can leave `draft.isPending` true for good, and the button with it.
- `StartForm.fill()` (175-179) clears the held text and calls `doc.start(text)`. Its button is disabled over 4,000 characters (282): a dead end when there is no engine.
- `KeptText` in `ProtocolNotices.tsx` shows any held text once the start box is gone. After `doc.start(…)` its line is "Your text is kept."; over 4,000 characters it offers "Copy it".
- `ProtocolBody.tsx:47-63` moves the focus to the review question when the box gives way after `started`. Nothing to add there.
- The document is opened by hand in three places, all through `doc.start(…)`: `StartForm`, the wait line's own "Fill it in myself" (`ProtocolStartBox.tsx`), and a later section asked for in the sidebar (`ProtocolBody.tsx:31-34`). While the protocol is still empty, "Research question" in the sidebar goes back to the start box (`doc.backToStart()`).
- `LeaveGuardDialog` is mounted once above every route (`App.tsx`) and already follows the address. `BrowserRouter` puts an address on screen in a transition: while a page's code still loads, the old page and its address stay.

**Interfaces:**
- Produces:

```ts
// stores/protocolStartText.ts
/** Where the text of a project that does not exist yet is held. */
export const NEW_PROJECT = 'new-project';
/** What the Protocol page does with the held text when it opens. (Exported only if another file imports it: knip counts types.) */
type Arrival = 'draft' | 'hand';
/** Noted once, by whoever opens the page; one note at a time. A draft needs a text: without one held, nothing is noted. */
export function setArrival(projectId: string, arrival: Arrival): void;
/** True once, for the arrival that was noted; it is forgotten in the same step. */
export function takeArrival(projectId: string, arrival: Arrival): boolean;
/** Forgets the note. With `unlessFor`, only when it is for another project. */
export function forgetArrival(unlessFor?: string): void;

// hooks/protocol/useProtocolDocument.ts, in ProtocolDocumentApi
/** "Fill it in myself": the held text becomes the review question. Too long for it, the text stays held and the notice offers it. */
startByHand(): void;

// lib/protocol/rules.ts (moved from components/protocol/draftCopy.ts, and used in TEXT for the same field)
export const QUESTION_LIMIT = 4000;
```

**Rules:**
- State: `arrival: {projectId: string; how: Arrival} | null` beside `texts`. `set` and `clear` for its project forget it, before the early return of `drop`. `clearAllStartText` forgets it too. `anyStartText` does not count it.
- `startByHand()`: with `text = startTextOf(projectId)`, over `QUESTION_LIMIT` (`text.length`, as today) call `start('')` and leave the text held; otherwise `clearStartText(projectId)` and `start(text)`. `StartForm.fill` becomes `doc.startByHand()`, and the button loses `disabled={tooLongForQuestion}`. The status line `limit` ("The review question holds 4,000 characters. You have {{n}}.") stays word for word.
- `start(question)` in `useProtocolDocument` calls `forgetArrival()` first: whoever opens the document by hand has turned the draft down, at any length of text and from all three places above.
- By hand on arrival: one mount effect in `useProtocolDocument`, declared after `useForm` (react-hook-form finishes mounting in effects of its own, and they must run first). If the read is empty and editable and `takeArrival(projectId, 'hand')`, call `startByHand()`. If it is not empty or not editable, call `forgetArrival()` and do nothing else: a draft noted for it must go too, because `ProtocolStartBox` is not mounted then and would send it when it next shows. The text stays held, and a stored answer is never replaced.
- Draft on arrival: one effect in `ProtocolStartBox`. When `!draft.isPending` (the read worked or failed) and `takeArrival(projectId, 'draft')`, call `start.mutate()`. It follows only `draft.isPending`. Do not look at `engine_problem`: the refusal path says it once and moves the focus. Do not add a sentence, a toast or a retry.
- Leaving: two effects in `LeaveGuardDialog`. One follows the `location` object: `forgetArrival(projectId)` when `useShellLocation()` names a project and `activeSection === 'protocol'`, otherwise `forgetArrival()`. The other forgets the note on the window's `popstate`: Back while the page's code still loads puts the same address back, and no effect that follows the address runs. The normal landing passes both: `pushState` fires no `popstate`, and the first new address on screen is the note's own.
- The app does not use `StrictMode`; taking the note in one step is what makes a second effect, a second render and Back harmless.

- [ ] **Step 1: Add the stubs, then write the failing tests.** `ProtocolArrival.test.tsx` uses `mountDraft`, `box`, `draftButton`, `typeIn`, `closingAsks` from `./draftPage` and the mocks at the top of `ProtocolStartText.test.tsx`; `beforeEach` calls `clearAllStartText()`. `arrive(how, text)` = `keepStartText('p1', text); setArrival('p1', how)`, before mounting.

```tsx
describe('arriving to draft', () => {
  it('starts by itself, once, with the text, and gives the focus to the wait line')
  // posts toEqual [{text: TEXT, request_id: any string}]; the wait line has focus; startTextOf('p1') === ''; closingAsks() false
  it('waits for the first state read')            // fake.hold: posts 0 and the box shows the text; release -> posts 1
  it('starts also when that read failed')         // failReads -> posts 1
  it('a changed text is not sent by itself')      // hold; typeIn('Other'); release; draftButton enabled; posts 0
  it.each(['effects run twice', 'the page left and opened again'])('%s: one request')
  // a) <StrictMode> around mountDraft's tree, through a new option `strict`; b) unmount, mount again: posts stays 1

  it.each([
    // [title, state after the POST, answer to the POST, sentence]
    ['no engine', {engine_problem: 'MISSING_API_KEY'}, {status: 409, code: 'MISSING_API_KEY'}, 'Drafting needs an AI engine.'],
    ['limit reached', LIMITED, {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'}, /^You have used today's AI drafts\./],
    ['no worker', {}, {status: 503}, 'Could not start the draft. Your text is kept.'],
    ['offline', {}, 'offline', 'Could not start the draft. Your text is kept.'],
    ['too many requests', {}, {status: 429}, 'Too many requests. Wait a minute and try again.'],
  ])('%s: the start box shows the text and the reason, once, and nothing is sent again')
  // sentence found exactly once; box has the text; closingAsks() true; unmount + mount: posts still 1
  // engine and limit: the sentence has the focus. Offline: failReads is on as well.

  it('too many requests: after the refusal the button is on again and sends the same request')
  // draftButton enabled; click -> posts 2 with the same request_id
  it('a draft without a text is never noted')     // setArrival('p1','draft') with nothing held -> takeArrival false
  it('a protocol written meanwhile: nothing is sent, now or later, and the text is offered')
  // empty: false, arrive('draft', TEXT): posts 0; takeArrival('p1','draft') false; startTextOf('p1') is TEXT;
  // notice 'Someone started this protocol while you were writing. Your text is kept.'
});

describe('arriving to fill it in by hand', () => {
  it('opens the document with the text as an unsaved review question, focused, and asks no AI')
  // value TEXT, toHaveFocus, startTextOf('p1') === '', posts 0
  it('with nothing typed opens the empty document')
  it('over 4,000 characters keeps the whole text in the notice, with Copy')
  // review question ''; 'Your text is kept.'; button 'Copy it'; startTextOf('p1') has all 60,000; closingAsks() true
  it('never replaces an answer that was written meanwhile')
  // empty: false, values {'protocol_metadata.review_question': 'Theirs'}: value 'Theirs'; notice 'Someone started this protocol while you were writing. Your text is kept.'
  it('is not done again after Back')              // unmount, mount: the start box shows, empty
});
```

```tsx
// protocolSidebar.test.tsx: its mount, plus serveDraft(); `click('overview')` is "Research question"
it.each([['a short text', TEXT], ['a text over 4,000 characters', 'x'.repeat(4001)]])(
  '%s, "Fill it in myself" pressed while the first read is pending: the start is off for good')
// fake.hold; arrive('draft', text); press; the document shows; empty the review question; click('overview'): the start box;
// release -> posts 0; the long text is in the box

// ProtocolPage.test.tsx: `failFirstRead` answers the second time with `options.read ?? fake.read()`
it('a draft noted while the protocol cannot be read: nothing is sent; Try again sends it once')
// serveDraft(); arrive; mount({read: empty(), failFirstRead: true}): 'Try again' shows, posts 0; click -> posts 1
it('a draft noted for a protocol I cannot edit: nothing is sent and the text stays held')
// mount({read: empty(false)}): posts 0; takeArrival false; startTextOf('p1') is TEXT (the kept-text notice is for editors only)

// arrivalNote.test.tsx: BrowserRouter > Suspense > LeaveGuardDialog + Routes; `/projects/:projectId/*` is a lazy page
// that the test releases. land() = navigate('/projects/new?tab=protocol'), then keepStartText and setArrival('new','draft')
it('waits through the landing: while the code of the page loads, once it shows, and in its sections')
it.each(['/projects/new?tab=articles', '/projects/p2?tab=protocol', '/projects/new/extraction/a1', '/settings', '/'])(
  'after the landing, going to %s forgets it; the text stays')
it.each(['a link', 'Back'])('left by %s while the code still loads: forgotten')
```

  Change the three tests that pin the dead end: over 4,000 characters `fillButton()` is **enabled**; a click opens the document, "Copy it" is there and the text is still held. In `ProtocolDraft.sequences.test.tsx` this must also hold with storage that refuses to write. In `AuthContext.startText.test.tsx` add: "another account finds neither the text of a new project nor its arrival" (`keepStartText(NEW_PROJECT, …)`, `keepStartText('p1', …)`, `setArrival('p1', 'draft')`, sign in as `u2`: both texts `''`, `takeArrival('p1', 'draft')` false).
- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol frontend/test/AuthContext.startText.test.tsx frontend/test/arrivalNote.test.tsx`. Expected: the new tests fail on `todo`; the three changed ones fail because the button is disabled.
- [ ] **Step 3: Implement** by the rules above.
- [ ] **Step 4: Run** the same command plus `frontend/test/hooks/useProtocolDocument.test.tsx`, `frontend/test/hooks/useProtocolDraft.test.tsx` and `frontend/test/leaveGuard.test.tsx`. Expected: PASS. These stay unchanged and green: `ProtocolStartBox.test.tsx:79` ("waits for the first state read before it can draft"), `:308` ("opening the page at the limit moves no focus"), `ProtocolNotices.draft.test.tsx:147` (over 4,000 → Copy).
- [ ] **Step 5: Commit** `feat(protocol): the start box can start by itself and never dead-ends`

---

### Task 2: Naming and creating the project

Work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`. The dialog and its four component tests do not change here: Task 3 changes them once.

**Files:**
- Create: `frontend/lib/projectName.ts`, `frontend/lib/projectName.test.ts`, `frontend/lib/copy/newProject.ts`, `frontend/test/hooks/useCreateProject.test.tsx`
- Modify: `frontend/hooks/useCreateProject.ts`, `frontend/services/projectsService.ts:27-48`, `frontend/pages/Dashboard.tsx:257-262` and `frontend/components/layout/SidebarHeader.tsx:136-141` (the adapter), `frontend/components/layout/SidebarHeader.tsx:47,110` and `MobileSidebar.tsx:52` (the initial), `frontend/lib/copy/index.ts`
- Test, changed: `frontend/test/services/projectsService.test.ts`
- Unchanged and green: `frontend/test/Dashboard.create.test.tsx`, `frontend/test/AddProjectDialog.validation.test.tsx`, `frontend/components/layout/SidebarHeader.test.tsx`, `frontend/test/leaveGuard.test.tsx`

**What is there:**
- `useCreateProject(onCreated)` serves both entry points. It turns `isCreating` off as soon as the answer is in and then waits for the project list: for that time a second click makes a second project.
- `createProject` calls the database function `create_project_with_member`. It sends `p_review_title`, which that function does not have (its parameters: `p_name`, `p_description`, `p_review_type`, `p_created_by`; `undefined` is dropped on the way, so it works). Two `as never` casts hide that; the generated types declare the function (`frontend/integrations/supabase/types.ts:2312-2320`). Without `p_review_type` the row stores `other`; a later slice changes that, not this one.
- Configuration edits the description (`frontend/components/project/settings/BasicInfoSection.tsx:45-53`). Nothing else needs it at creation.
- `useGuardedNavigate()` gives `(to, options?, onNavigate?)`: `onNavigate` runs with the navigation: at once, or after "Leave without saving", and never after "Keep editing". After "Leave", `LeaveGuardDialog` gives the focus back to `asker` in `useLeaveGuardStore` (`@/stores/leaveGuard`).
- `forThisAccount(promise)` in the start-text store rejects with `AccountChanged` when the account changed while the promise was on its way (`useProtocolDocument.ts:146-190` shows its use).
- Names now come from free text, and `name[0]` shows half an emoji.

**Interfaces:**
- Consumes (`@/stores/protocolStartText`): from Task 1 `NEW_PROJECT` (the key of the text of a project that does not exist yet) and `setArrival(projectId, 'draft' | 'hand')` (what the Protocol page does when it opens; a later change of the text forgets it); existing `startTextOf(key)`, `keepStartText(key, text)`, `clearStartText(key)`, `forThisAccount`.
- Produces:

```ts
// lib/projectName.ts: pure
/** A project's name from the text it starts with. */
export function projectNameOf(text: string): string;
/** The first visible character, for the small square beside a name. 'P' without one. */
export function projectInitial(name: string | undefined): string;

// hooks/useCreateProject.ts (Task 3 exports the two types, when the dialog imports them)
/** What was chosen in the dialog. The idea itself is read from the start-text store. */
type NewProject = {how: 'draft' | 'hand'} | {how: 'records'; name: string};
/** What became of it. `protocolOpened`: the Protocol page is opening, and takes the focus. */
type Creation = 'failed' | 'created' | 'protocolOpened';
export function useCreateProject(onCreated?: () => void): {create: (request: NewProject) => Promise<Creation>; isCreating: boolean};

// services/projectsService.ts
export function createProject(name: string): Promise<ErrorResult<CreateProjectResult>>;   // rpc('create_project_with_member', {p_name: name}), typed: no cast
```

**The name rule**, in this order:
1. Split into lines at `\r\n`, `\n`, `\r`, U+2028, U+2029. In each, turn control characters (`\p{Cc}`, NUL included: common in text copied from a PDF, and refused by the database) into spaces, fold white space to one space, trim. Take the first line that is not empty.
2. Up to 80 UTF-16 units: the whole line.
3. Longer: take whole visible characters (`Intl.Segmenter`, granularity `grapheme`) while they fit in 80 units. If the line goes on in the middle of a word, go back to the last space. If that leaves fewer than 3 visible characters, or there is no space (one long word, or a script without spaces), keep the 80-unit piece. Trim. No "…".
4. Fewer than 3 visible characters, or no line: `t('newProject', 'untitled')`.

Walk the segments only as far as needed: the line can be 60,000 characters long.

**The order in `create`:**
1. No user: today's toast, `'failed'`. Already creating (a ref, set before the first `await`): `'failed'`, nothing sent.
2. `isCreating` on. Name = `records` ? `name.trim()` : `projectNameOf(startTextOf(NEW_PROJECT))`. Call the service once; never retry.
3. Failed: today's toast (`Error creating project: <message>`); reload the project list without waiting (if only the answer was lost, the project shows up there); the text stays where it is; both guards off; `'failed'`.
4. Created: today's success toast; wait for the list, as today (the bar reads the new name from it).
5. For all three choices, so that an idea typed before "I already have records" is kept too: `keepStartText(id, startTextOf(NEW_PROJECT))`, then `clearStartText(NEW_PROJECT)`. Then `onCreated?.()`.
6. Navigate: `records` → `/projects/<id>` (Articles, as today). Otherwise `/projects/<id>?tab=protocol`, with an `onNavigate` that calls `setArrival(id, how)` and sets `asker: null` in the leave guard's store: the page takes the focus, not the button that asked. Then both guards off. `'protocolOpened'` when that `onNavigate` has run by now, otherwise `'created'` (records, or the question about unsaved edits is open).

Both waits (the service, the list) go through `forThisAccount`. If the account changed, the answer is nobody's: nothing more is said, no text moved, no note, no navigation, both guards off, `'failed'`. Otherwise the next account's idea could move into this one's project and be sent. A `try/catch` the compiler refuses goes into a plain function beside the hook.

**The adapter**, the same in both callers, until Task 3 replaces it: `onProjectCreate={({name}) => create({how: 'records', name}).then((creation) => creation !== 'failed')}`. The old description field is not sent from here on; it goes in Task 3, and nothing ships in between.

The current project needs no refresh: the page loads a new id by itself.

**Copy:** `lib/copy/newProject.ts`, registered in `lib/copy/index.ts` as `newProject`, with one key: `untitled: 'Untitled review'`. Task 3 adds the others and deletes the `addDialog*` keys.

- [ ] **Step 1: Add the stubs, then write the failing tests**

```ts
// projectName.test.ts
it.each([
  ['a short line', 'Do statins help?', 'Do statins help?'],
  ['a long line, cut at a word', <the heart failure example, 111 characters>, 'In adults with heart failure, do machine-learning models predict 30-day'],
  ['exactly 80', 'a'.repeat(39) + ' ' + 'b'.repeat(40), <the same>],
  ['a cut that falls right after a word', 'a'.repeat(40) + ' ' + 'b'.repeat(39) + ' more', 'a'.repeat(40) + ' ' + 'b'.repeat(39)],
  ['one long word', 'x'.repeat(200), 'x'.repeat(80)],
  ['a tiny word before a long one', 'A ' + 'x'.repeat(200), 'A ' + 'x'.repeat(78)],
  ['several lines, blank ones first', '\r\n  \n Sepsis  in\tchildren \r\nBackground: …', 'Sepsis in children'],
  ['NUL and other control characters', 'Sep\u0000sis\u0007 care', 'Sep sis care'],
  ['nothing', '', 'Untitled review'], ['blank', ' \n\t', 'Untitled review'],
  ['two characters', 'AI', 'Untitled review'], ['three', 'ICU', 'ICU'],
  ['one family emoji is one character', '👨‍👩‍👧', 'Untitled review'],
])('%s')
it('never cuts an emoji or an accent in two')
// 'x'.repeat(75) + '👨‍👩‍👧' + 'y'.repeat(20) -> 'x'.repeat(75); 'x'.repeat(79) + 'e\u0301' + 'yyy' -> 'x'.repeat(79)
it('is quick on a single line of 60,000 characters')   // length <= 80
it.each([['Alpha', 'A'], ['🫀 heart', '🫀'], ['', 'P'], [undefined, 'P']])('the initial of %j is %s')

// projectsService.test.ts: add `rpc: vi.fn()` to the mock
it('creates with the name alone')                      // rpc called with ('create_project_with_member', {p_name: 'X'}), exact object keys
it('returns ok:false when the call fails, or answers without an id')
```

```tsx
// useCreateProject.test.tsx: renderHook in QueryClientProvider + MemoryRouter; mocks as in Dashboard.create.test.tsx
it('draft: names it after the text, opens Protocol, and text and wish go with it')
// 'protocolOpened'; createProject('Do statins help?'); '/projects/new-1?tab=protocol'; startTextOf('new-1') is the text; startTextOf(NEW_PROJECT) ''; takeArrival('new-1','draft') true
it('by hand: the same, with its own wish')
it('by hand with nothing typed: "Untitled review"')
it('records: the given name, trimmed, and Articles; an idea typed before waits in the project and nothing starts')
// 'created'; '/projects/new-1' without a query; startTextOf('new-1') is the idea; both arrivals false
it('a second call before the landing creates nothing') // hold invalidateQueries: isCreating stays true; second create -> 'failed'; createProject once
it('a failure keeps the text, says why, reloads the list and can be tried again')
// 'failed'; toast.error('Error creating project: rpc failed'); startTextOf(NEW_PROJECT) is the text; list key invalidated; no navigation; isCreating false
it('unsaved edits: nothing is noted until the person leaves')
// useLeaveGuardStore.setState({page: {stays: () => false}}); create -> 'created': address unchanged, takeArrival false, startTextOf('new-1') is the text;
// confirmLeave() -> address, then takeArrival true and the store's asker null
it.each(['before the answer', 'while the list reloads'])('the account changed %s: nothing moves and nothing opens')
// clearAllStartText(), then keepStartText(NEW_PROJECT, 'Theirs'): still held there; startTextOf('new-1') ''; no arrival; address unchanged; 'failed'
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/projectName.test.ts frontend/test/hooks/useCreateProject.test.tsx frontend/test/services/projectsService.test.ts frontend/test/Dashboard.create.test.tsx frontend/test/AddProjectDialog.validation.test.tsx frontend/components/layout frontend/test/leaveGuard.test.tsx`. Expected: the new tests fail on `todo`, the changed service test because more than the name is sent.
- [ ] **Step 3: Implement.** Use `projectInitial` in the three places that read `name[0]` (`SidebarHeader.tsx:47,110`, `MobileSidebar.tsx:52`).
- [ ] **Step 4: Run** the same command, then `npm run typecheck`, `npm run deadcode`, `npm run deadcode:production` and `uv --directory backend run python ../scripts/fitness/check_copy_keys.py`. Expected: PASS, zero findings.
- [ ] **Step 5: Commit** `feat(projects): a project is named after its idea and created once`

---

### Task 3: The dialog asks what you want to find out

Work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`. Load `frontend-ux`.

**Files:**
- Create: `frontend/components/protocol/startQuestion.ts`
- Modify: `frontend/components/project/AddProjectDialog.tsx` (rewrite), `frontend/components/protocol/ProtocolStartBox.tsx:42-52` (its schema moves out), `frontend/pages/Dashboard.tsx:125-262`, `frontend/components/layout/SidebarHeader.tsx` (the switcher's ref, the dialog's props), `frontend/hooks/useCreateProject.ts` (export its two types), `frontend/lib/copy/newProject.ts`, `frontend/lib/copy/project.ts:12-25`, `.agents/skills/frontend-ux/SKILL.md:296-298`
- Test: `frontend/test/AddProjectDialog.validation.test.tsx` → rename to `AddProjectDialog.test.tsx`; `frontend/test/Dashboard.create.test.tsx`; `frontend/components/layout/SidebarHeader.test.tsx`; `frontend/test/leaveGuard.test.tsx`

**What is there:**
- The dialog asks for a name and a description through `AppDialog`, with props `{open, onOpenChange, onProjectCreate, isCreating}`; both callers adapt the hook to it. Its `<form>` has no submit handler, so Enter does nothing, and `maxLength` cuts a pasted name in silence.
- `useCreateProject(onCreated)` (`@/hooks/useCreateProject`) gives `create(request: NewProject): Promise<Creation>`. `NewProject` is `{how: 'draft' | 'hand'}` or `{how: 'records', name}`; for the first two it reads the idea from the start-text store under `NEW_PROJECT` (`@/stores/protocolStartText`; `useStartText(key)`, `startTextOf(key)`, `keepStartText(key, text)`). `Creation` is `'failed'` (nothing made), `'created'`, or `'protocolOpened'` (the Protocol page is opening and takes the focus itself). When a project exists, `create` moves the text to it and calls `onCreated`, which closes the dialog, before it answers.
- Configuration edits the description (`frontend/components/project/settings/BasicInfoSection.tsx:45-53`). Nothing else needs it at creation.
- `AppDialog` has one confirm button; three actions need `Dialog`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogBody`, `DialogFooter` from `ui/dialog`. Radix unmounts the content on close, so state inside it starts afresh.
- `StartForm` in `ProtocolStartBox.tsx` has the same box: schema at 45-52, `overLimit` at 42-43, label, text and error at 196-219. It follows the store (160-166): `useStartText`, and an effect that calls `form.setValue` when the held text differs.
- Radix gives the focus back to a `DialogTrigger` only. This dialog has none, so today every close leaves the focus on `<body>`. `LeaveGuardDialog` gives it back to `asker` in `useLeaveGuardStore` (`@/stores/leaveGuard`), which after a creation is a field of the closed dialog: also `<body>`.
- `Dashboard` returns early while loading (140-161) and on a failed read (163-172), both without the dialog: a list reload that fails takes the dialog away.

**Interfaces:**
- Produces: `components/protocol/startQuestion.ts` exporting `overLimit(key: 'limit' | 'draftLimit', n: number): string`, `startQuestionSchema` and `type StartQuestion`, moved from `ProtocolStartBox.tsx` without a change of behaviour, and used by both boxes.
- `AddProjectDialog` props: `{open: boolean; onOpenChange: (open: boolean) => void; onCreate: (request: NewProject) => Promise<Creation>; isCreating?: boolean; opener: RefObject<HTMLButtonElement | null>}`. `opener` is the button that gets the focus back: the hub's "New Project" in the bar, the sidebar's switcher. Both callers pass `create` itself; the adapters go.

**Copy**, added to `newProject` beside `untitled`:

```ts
hint: 'A rough idea is enough. You can also paste a protocol.',
records: 'I already have records',
recordsTitle: 'Name your project',
recordsHint: 'You go straight to Articles to import your records. The protocol stays one click away.',
nameLabel: 'Project name',
namePlaceholder: 'For example: Exercise for chronic low back pain',
nameTooShort: 'Write at least 3 characters.',
nameTooLong: 'The name holds up to 100 characters. You have {{n}}.',
create: 'Create project',
creating: 'Creating your project…',
```

Reused: `protocolStart` keys `title` (What do you want to find out?), `label`, `placeholder`, `textGoes`, `draft`, `fillMyself`, `draftEmptyText`, `draftLimit`; `common.back`. **All 14** `addDialog*` keys of `lib/copy/project.ts` go in this task.

**Step "idea" (first, always):**

```
What do you want to find out?                                   x
A rough idea is enough. You can also paste a protocol.
[ text box, grows to its limit, then scrolls inside            ]
Your text goes to the AI service that writes the draft.
I already have records          Fill it in myself  [Draft my protocol]
```

- Title and description are the dialog's own. The label is `sr-only`. The box starts with `startTextOf(NEW_PROJECT)`, keeps each change with `keepStartText(NEW_PROJECT, text)`, and follows `useStartText(NEW_PROJECT)` with the effect of `StartForm`. So closing by any way, and opening again from either entry point, shows the text again; and when another account takes over the tab, an open dialog is empty at once and the next key keeps only itself. (It also empties while it closes after a creation: the text has moved.)
- "Draft my protocol" is the submit button (filled). Nothing typed: `draftEmptyText` on the field, focus in it, `onCreate` not called.
- Over 60,000 characters (trimmed length, as in `StartForm`): the `draftLimit` sentence shows at once, Draft is off, the other two stay on. No `maxLength` anywhere.
- "Fill it in myself" (`outline`) calls `onCreate({how: 'hand'})` with any text, also none and also over the limit. No validation.
- "I already have records" (`ghost`, far left) opens the step below and creates nothing.
- Enter is a new line in the box. It never submits.
- The dialog says nothing about the engine, a limit or a model, and makes no request: these are known only per project.

**Step "records":** title `recordsTitle`, description `recordsHint`, one field `nameLabel`, "Back" (`outline`) and "Create project" (filled, submits, also on Enter). The name: trimmed, 3 to 100 characters. No `maxLength`: a longer one stays whole and `nameTooLong` says the count (`fillCopy` from `@/lib/protocol/fillCopy`). "Back" returns to the idea with its text; it makes nothing. Opening the dialog again starts at the idea.

**Both steps:**
- Focus goes to the field when a step opens, and back to it when `onCreate` answered `'failed'`.
- Creating: all buttons of the step off, field `readOnly`, and `creating` in a `role="status"` line that is always mounted. Close, Escape and a click outside keep working, and the creation goes on. The hub's button loses `disabled={creating}`: a disabled button cannot take the focus back, and the dialog's own buttons are off.
- Focus on close: `onCloseAutoFocus` on `DialogContent` always prevents the default, then

  | Closed by | Focus |
  |---|---|
  | X, Escape, a click outside | `opener` |
  | A creation, `'protocolOpened'` | Not moved: the Protocol page takes it (review question, wait line or reason). Its reason takes it only from `<body>`, so the opener must not have it |
  | A creation with records | `opener`: in the sidebar the switcher, which stays. The hub's button is gone with the hub (and a run page's switcher with its shell): the new page starts at its top, as when a project is opened from the list |
  | A creation while the question about unsaved edits is open (`waiting` in the leave guard's store) | Stays in the question. Set `asker` in that store to `opener`: "Keep editing" then gives it to the switcher |

  Keep "the page takes the focus" in a ref of the dialog component, set from `onCreate`'s answer (it is in before the closed content unmounts) and reset in `onOpenAutoFocus`: a dialog closed with Escape while creating gets the answer after it closed.
- Layout: size `md`; no size, padding, height or colour class on the content or on a `Button`; the `<form>` around body and footer is `className="contents"`. Footer: `className="sm:justify-between"`, as `ZoteroImportDialog.tsx:490`. Below `sm` the dialog is a bottom sheet and all three buttons stack, Draft on top; the group of the right two needs the same `flex-col-reverse … sm:flex-row` as the footer. All buttons `size="sm"`: that carries the 44px target.
- Three actions without Cancel is this plan's decision (R8). Do not add one. In `.agents/skills/frontend-ux/SKILL.md`, § 8, add to the end of the "Footer" rule, in one sentence: "Exception, also to the footer line in § 3: a dialog whose actions are different ways on (New project) has no Cancel; X, Escape and a click outside close it."

**Dashboard:** one return at the end, with `header`, a `body` that also covers loading and error, and one `AddProjectDialog`. The markup of each state does not change. The ref goes on the bar's "New Project" button, which every state has.

- [ ] **Step 1: Write the failing tests**

```tsx
// AddProjectDialog.test.tsx: beforeEach clearAllStartText(); drawn with a button as its opener
describe('the idea', () => {
  it('asks one question, says where the text goes, and offers three ways on')
  // title, hint, textGoes; the three buttons; no "Description", no "Project name", no link or line about an engine
  it('has the focus in the box, and Enter is a new line')          // onCreate not called; value has '\n'
  it.each(['', '  \n'])('nothing typed (%j): says so on the field and creates nothing')  // aria-invalid, focus
  it('Draft my protocol asks for a draft; the text is held for the project')   // onCreate({how:'draft'}); startTextOf(NEW_PROJECT)
  it('Fill it in myself works with nothing typed and with 60,001 characters')
  it('over 60,000 characters: says the count, cuts nothing, and only the draft is off')
  it('closed with Escape and opened again: the text is there')
  it('another account takes over the tab while it is open: the box is empty and the next key keeps only itself')
  // type 'Mine'; act(clearAllStartText): box ''; type 'x': startTextOf(NEW_PROJECT) === 'x'
  it('emptying the box asks nothing on closing the tab')           // beforeunload through useAnyStartText: true with text, false after
});
describe('with records', () => {
  it('asks only for a name; Enter creates')                        // {how:'records', name:'abc'}
  it('Back keeps the idea and gives the box the focus')
  // the name tests stay, behind a click on 'I already have records': empty and two characters show nameTooShort;
  // a pasted name of 101 characters shows the count, keeps all 101 and does not submit
});
describe('creating', () => {
  it.each(['idea', 'records'])('%s: buttons off, text readable and unchanged, and it says so')   // readonly, not disabled; status text
  it.each(['idea', 'records'])('%s: a failure leaves the dialog, the text and the focus')         // onCreate resolves 'failed'
});
describe('the focus when it closes', () => {
  it.each(['Escape', 'the X', 'a click outside'])('%s: the button that opened it')
  it("'protocolOpened': not that button")                          // onCreate closes, then answers; focus on body, for the page
  it("'created': that button")
  it('closed with Escape while creating, then opened and closed again: that button')   // a late 'protocolOpened' is not remembered
});

// Dashboard.create.test.tsx: make useProjectsQuery's answer changeable; Where also shows the search
it('an idea opens Protocol, once')                                 // '/projects/new-1?tab=protocol'; createProject('Fresh review') once
it('with records it opens Articles')                               // '/projects/new-1'
it('a failed creation keeps the dialog and the idea')
it('closed with Escape while creating; it fails; opened again: the idea is there')
// hold createProject; Draft; Escape: no dialog, "New Project" has the focus; {ok: false}: toast.error; open: the box has the text
it.each(['isLoading', 'isError'])('a list read that is %s keeps the dialog and its text')
```

  `SidebarHeader.test.tsx`: "navigates to the returned project exactly once" now types the idea and presses "Draft my protocol"; the one visit is `/projects/new-1?tab=protocol`. `leaveGuard.test.tsx`: `CREATE` gains a click on "I already have records" and still lands on `/projects/new-1`; its `asker` changes from `null` to `switcher`, so the table itself shows where "Keep editing" puts the focus (and `| null` leaves the type). Add:

```tsx
it('a draft asked for from a page with edits: Keep editing leaves the text in the new project and starts nothing')
// mount('protocol','edits'); sidebar, type, Draft; answer(leaveStay): address unchanged, startTextOf('new-1') is the text, takeArrival('new-1','draft') false, switcher() has the focus
it('…and Leave opens the new protocol to draft')                   // lands '/projects/new-1?tab=protocol'; takeArrival true (ProjectView is a stub here); switcher() has no focus
it('with records from the sidebar: Articles opens and the switcher has the focus')   // mount('overview','nothing'); CREATE
it('text left in the closed dialog is asked about when signing out, not when moving')
```
- [ ] **Step 2: Run** `npx vitest run frontend/test/AddProjectDialog.test.tsx frontend/test/Dashboard.create.test.tsx frontend/components/layout/SidebarHeader.test.tsx frontend/test/leaveGuard.test.tsx`. Expected: red, because the question is not on screen; the two list cases because the dialog is gone.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command plus `frontend/components/protocol`, then typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`. Expected: PASS, zero findings. The e2e flows are red from here until Task 5: they look for the old words.
- [ ] **Step 5: Look at it.** `/design-review` of the dialog at 1440 and 360 px, light and dark: empty, a long pasted text, over the limit, creating, the name step with an error. The text scrolls inside the dialog and the buttons stay in view.
- [ ] **Step 6: Commit** `feat(projects): New project starts from what you want to find out`

---

### Task 4: One plain line for each review type

Work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`. Load `frontend-ux`. Independent of Tasks 1 to 3.

**Files:**
- Create: `frontend/lib/copy/reviewTypes.ts`
- Modify: `frontend/lib/copy/index.ts`, `frontend/types/project.ts:18-48`, `frontend/components/ui/select.tsx:110-131`, `frontend/components/protocol/ProtocolField.tsx:137-171`
- Test: `frontend/components/protocol/__tests__/ProtocolDocument.test.tsx`

**What is there:** the type is a `Select` whose options show `REVIEW_TYPES[type].label`. `REVIEW_TYPES` also has `description` and `badge`, which nothing reads. `SelectItem` puts all its children in `ItemText`, which Radix copies into the closed field and uses as the option's name: a line placed there would show up in both. `switch` in the same file already has a hint tied in by `aria-describedby` (94-111).

**Interfaces:**
- Produces: `REVIEW_TYPES: Record<ReviewType, {label: string; line: keyof typeof reviewTypes}>`, each `line` a quoted key, so a type without a line fails the typecheck; `description` and `badge` are deleted. `SelectItem` takes an optional `hint?: string`.

**Copy** (namespace `reviewTypes`). Existing types only; the labels do not change:

```ts
lineInterventional: 'Whether a treatment or another action works, and how safe it is.',
linePredictive: 'How well a model tells what will happen to a person.',
lineDiagnostic: 'How well a test finds a condition that is there now.',
linePrognostic: 'Which factors go together with how people with a condition do later.',
lineQualitative: 'What people say about their experiences, views and reasons.',
lineOther: 'None of these, or not decided yet.',
```

**Rules:**
- Under the field: the line of the chosen type, `text-[13px] text-muted-foreground`, id `${id}-hint`, in the trigger's `aria-describedby` with the ids already there. Readers who cannot edit see it too. No line with no type, with a stored value this page does not know, or for the `status` field, which shares this code.
- In the list: `hint` is drawn below the name, outside `ItemText`, smaller and muted. The option's accessible name stays the bare label; the line is its description (`aria-describedby`, `useId`). Without `hint`, `SelectItem` renders exactly what it does today: every other select in the app uses it.
- At 360 px the list is not wider than the screen: `max-w-[var(--radix-select-content-available-width)]` on this `SelectContent`, and the line wraps. Task 5 measures it in the browser.

- [ ] **Step 1: Write the failing tests**

```tsx
it.each(Object.keys(REVIEW_TYPES))('%s: its line is under the field, in the list, and in neither name')
// mount({review_type}): the field's text is exactly the label; toHaveAccessibleDescription contains the line
// open: getByRole('option', {name: label}) toHaveAccessibleDescription(line)
it('choosing another type changes the line at once')
it('no type, no line; the status field has none')          // no `${id}-hint` in the page, options without a description
it('a reader sees the line too')                           // can_edit: false
```
- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol/__tests__/ProtocolDocument.test.tsx`. Expected: red, no description on field or options.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run frontend/components frontend/lib frontend/test`, typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`. Expected: PASS. The existing option tests (`ProtocolDocument.test.tsx:117-126`) and `prosperoMarkdown.test.ts` do not change.
- [ ] **Step 5: Look at it.** `/design-review` of the open list and the field at 1440 and 360 px, light and dark, the highlighted option included; then any other select of the app, to see that it did not move.
- [ ] **Step 6: Commit** `feat(protocol): each review type says in one line what it is for`

---

### Task 5: In the browser, one e2e helper, every gate

Work in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`.

**Files:**
- Create: `frontend/e2e/_fixtures/new-project.ts`
- Modify: `frontend/e2e/flows/{protocol,protocol-draft,protocol-board,protocol-connect}.ui.e2e.ts`, `frontend/e2e/flows/projects.e2e.ts:68-118`, `frontend/e2e/README.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md` (§6.2)

**What is there:** four flows each have a copy of `createProject`, a `made` registry (`names`, `ids`, `windows`) and an `afterEach` that removes what the test made. `projects.e2e.ts` has the same steps inline twice; the first of them never deletes its project. All look for the placeholder "Systematic Review on Type 2 Diabetes" and the button "Create Project", which are gone. `protocol-connect` passes a full name; the others pass a label.

**Interfaces:**
- Produces:

```ts
// _fixtures/new-project.ts
export const made: {names: Set<string>; ids: Set<string>; windows: Set<BrowserContext>};
/** For `test.afterEach`: closes the windows, then deletes by id, then by name (a case that failed before the address changed knows the name only). */
export async function removeMade(): Promise<void>;
/** `E2E <label> <time>-<random>`: the only names these tests ever delete. */
export function uniqueName(label: string): string;
/** New Project -> I already have records -> name -> Create project. Lands on Articles; returns the id. */
export async function createProject(page: Page, name: string): Promise<string>;
/** The project an idea just made: waits for `/projects/<id>?tab=protocol`, notes the id for removal and returns it. */
export async function landedOnProtocol(page: Page): Promise<string>;
```

**Rules:**
- An idea's first line is a `uniqueName`, added to `made.names` before the submit, so the name the page makes from it can be removed. Deletion is only ever by an id or a full name this test made.
- No model runs: `draftRoute(page)` in `protocol-draft.ui.e2e.ts` answers the draft route. Give it `refuse: {status: number; code: string} | null`, used by the next POST. The start on arrival is always sent, so a refused case sets `refuse` **and** the matching `engine_problem` in `state`.
- While a dialog is open, the page behind it is out of the accessibility tree. `violations` and `expectFitsPhone` look only at `main` and `header`: give both a parameter for where to look, and use it for `[role=dialog]` and, for the type list, `[role=listbox]`.
- The width in `expectFitsPhone` is the document's (`documentElement.scrollWidth`). A dialog and a list are portalled, `fixed` and clipped: they never widen it, so that check cannot fail for them. For a root that is a dialog or a list, also require `scrollWidth <= clientWidth` on the root itself and on every element inside it whose computed `overflow-y` is `auto` or `scroll` (the dialog's body, the list's viewport, the text box), and name the element that fails.

- [ ] **Step 1: Write the fixture and move the five files to it.** Delete the four copies and the two inline blocks; both tests in `projects.e2e.ts` now delete their project. Their assertions (bare address, "No articles yet", the import menu) stay: they are the proof that "I already have records" lands on Articles.
- [ ] **Step 2: Write the new cases** in `protocol-draft.ui.e2e.ts`

```ts
test("an idea becomes a running draft in one submit, by keyboard alone")
// from the hub: Tab to New Project, Enter, type two lines, Tab to Draft my protocol, Enter
// address ?tab=protocol; the wait line has the focus; posts: exactly one, with both lines; reload: still one
test("the same dialog in the sidebar does the same, and by hand it fills the review question")
// draft from another project's switcher; then by hand: Review question has the text and the focus, Save is offered, no further post
test("a start that is refused keeps the text and says why")
// limit: address ?tab=protocol, the sentence, the text in the box; one post
test("a long pasted text without an engine loses nothing")
// 60,000 characters in the dialog, by hand: "Your text is kept.", Copy it, the clipboard has all of it (grant clipboard-read and -write)
test("a creation that fails keeps the text, and the next try works")
// page.route("**/rest/v1/rpc/create_project_with_member", 500), then unroute; one project in the end
```

  Extend the existing phone case (360 x 740) and the axe case (both themes) with the dialog: idea, `LONG_TEXT`, over the limit, the name step with its error; and with the open review type list. The start box for an empty protocol stays covered by the existing cases, which reach it through `createProject` and `openProtocol`.
- [ ] **Step 3: Run** against this worktree's own page: `npm run dev -- --port 8090`, `E2E_FRONTEND_URL=http://127.0.0.1:8090 npx playwright test --project=local-ui protocol projects.e2e.ts`. The local API and database are the shared ones: change neither. If this worktree has no `.env` files, ask the controller for them; do not open or print one. Break one new case on purpose first and see it fail. Do the same for each new width check: a child with `min-w-[40rem]` in the dialog's footer, in its body and in the list must each turn the phone case red; take them out again. Afterwards no project named `E2E …` of your run is left. Stop only the server you started.
- [ ] **Step 4: Docs.** `frontend/e2e/README.md`: add `new-project` to the fixture list (line 21). Stage 1 design §6.2, after "with whatever was typed as the review question": "A text over 4,000 characters stays beside the empty document, with Copy. The New project dialog leads to the same two ways." Update `last_reviewed`.
- [ ] **Step 5: Run every gate**

```bash
cd /Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start
npm run typecheck && npm run lint && npm run test:run && npm run build
npm run deadcode && npm run deadcode:production
for c in copy_keys ui_primitives button_scale frontend_data_path react_query_keys file_size; do
  uv --directory backend run python ../scripts/fitness/check_$c.py || echo "FAILED: $c"
done
bash scripts/docs/check-frontmatter.sh
git grep -nE "addDialog(Title|Desc|Name|Opt|Creat|More)|Systematic Review on Type 2 Diabetes" -- frontend
git diff --stat origin/dev...HEAD -- backend
git status --short backend
```

  Expected: green, zero findings, and nothing from the last three commands. (Three dots: only what this branch changed, also after other work has landed on `dev`.)
- [ ] **Step 6: Commit** `test(projects): from an idea to a running draft in the browser`

---

## Spec section 8 → tests

`Arrive` = `ProtocolArrival.test.tsx`, `Name` = `projectName.test.ts`, `Create` = `useCreateProject.test.tsx`, `Dialog` = `AddProjectDialog.test.tsx`, `Hub` = `Dashboard.create.test.tsx`, `Side` = `SidebarHeader.test.tsx`, `Guard` = `leaveGuard.test.tsx`, `Note` = `arrivalNote.test.tsx`, `Doc` = `ProtocolDocument.test.tsx`, `E2E` = `protocol-draft.ui.e2e.ts`.

| Must be shown | Test |
|---|---|
| Idea to a running draft in one submit, from both entry points | `E2E`: "an idea becomes a running draft…", "the same dialog in the sidebar…"; `Hub`, `Side`; `Arrive`: "starts by itself, once…" |
| By hand | `Arrive`: "opens the document with the text…"; `E2E`: "the same dialog in the sidebar…" |
| With records, to Articles | `Create`: "records: …"; `Hub`: "with records it opens Articles"; `projects.e2e.ts` |
| No description asked | `Dialog`: "asks one question…" |
| The AI line is there | `Dialog`: "asks one question…" |
| Name rule: long, short, several lines, emoji | `Name` |
| Creation failure keeps the text | `Create`: "a failure keeps the text…"; `Dialog`: "a failure leaves the dialog…"; `Hub`: "closed with Escape while creating; it fails…"; `E2E`: "a creation that fails…" |
| Each refusal after creation shows text and reason | `Arrive`: the five rows; `E2E`: "a start that is refused…" |
| Long paste without an engine loses nothing | `Arrive`: "over 4,000 characters…"; `E2E`: "a long pasted text…" |
| Start box still there for an empty protocol | existing `ProtocolStartBox.test.tsx`; existing `E2E` cases |
| One line per review type | `Doc`: "%s: its line is under the field…" |
| States of 4.8: empty, creating, name too short | `Dialog`: "nothing typed…", "buttons off…", the name tests |
| 360 px, 44 px, keyboard alone, dark, axe | `E2E`: phone case (document, dialog, its body, the open list), axe case, "…by keyboard alone"; `Dialog`: "the focus when it closes"; `Guard`: the `CREATE` rows |
| The text goes to the AI only for a current press, under its own account | `Arrive`: "a protocol written meanwhile…"; `protocolSidebar.test.tsx`: "…pressed while the first read is pending"; `Note`; `Create`: "the account changed…"; `Dialog`: "another account takes over…" |
| Previous API: nothing new offered, drafting and saving still work | Nothing new is sent or read; the existing draft and save flows run unchanged |
| Text a person wrote is not replaced or lost (section 2) | `Arrive`: "never replaces an answer…"; `Hub`: "a list read that is…"; `Guard`: "Keep editing…"; `AuthContext.startText.test.tsx` |
| Roles (section 2): only a manager starts | `Arrive` through the existing `can_edit` rule; whoever creates a project is its manager |
