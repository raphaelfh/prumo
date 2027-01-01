---
status: shipped
last_reviewed: 2026-12-22
owner: '@raphaelfh'
shipped_on: 2026-12-23
---

# Connect my Claude and the Methods sentence (slice `connect`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1141.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A manager connects their own Claude to prumo from the protocol page with one prefilled link, one box to tick and an automatic check; and Reporting → Methods states how often eligibility changed after screening began.

**Architecture:** Frontend only: every server fact already ships. The dialog reads the user's connections through the hook Settings already uses; a pure function turns the rows into none, read or edit. The open state is a search param (`?connect=claude`), so any other place can link to the dialog. The Methods sentence is one more pure line in `buildMethodsText`; the start of screening it needs comes from the protocol read, because the Methods read does not carry it.

**Tech Stack:** React 19 + React Compiler, TanStack Query, React Router, shadcn/Radix, Tailwind 4, Vitest + MSW, Playwright + axe.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md): section 8 item 3 (`connect`); sections 6.7 (Methods), 6.8, 6.9 (Connect, Methods sentence, phone header), 7; the `connect` and `every UI slice` rows of section 9.

## Global Constraints

- **Seats are general engineers: read `$WT/.claude/agents/ship-implementer-frontend.md` first and work by it.** Load the skills it lists, and `frontend-ux` for Tasks 3 to 5. Where that file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/pp-connect`, branch `claude/pp-connect`, cut from `dev` after the `document` slice merged. **`board` merges first: rebase on it before Task 4**, and never measure the bar without its two pills. Absolute paths; `pwd` first; never push. It needs its own `npm ci`.
- **Facts about the page were read at `553d1919` of `claude/pp-document`.** The last round there and `board` (its Task 3) both change `ProtocolHeaderActions.tsx`. Read it as merged before Task 4; keep this plan's behaviour, adapt the wiring and say so in the report.
- **Stay inside the file list.** `board` and `draft` run at the same time; `board` merges first. Never edit `ProtocolPage.tsx`, `ProtocolBody.tsx`, `ProtocolStartBox.tsx`, `ProtocolNotices.tsx`, `useProtocolDocument.ts`, `lib/copy/{index,protocol,protocolStart,layout}.ts`, `lib/query-keys/*`, `types/api/*` or `protocol.ui.e2e.ts`. `ProtocolPage.test.tsx` belongs to `board`; Task 4 changes one assertion in it and nothing else.
- **No backend code, no migration, no API type change.** Never upgrade, downgrade, stamp or reset the shared local database.
- **Red first.** Each named test is written and seen failing before its implementation. A test marked "pins" may pass at once.
- **Data path.** component, hook, service (`ErrorResult<T>`), `apiClient`. Keys from factories.
- **Copy** goes through `t(namespace, key)` with quoted literal keys (`check_copy_keys.py`). English only. New dialog keys go in `connectedApps`, prefix `claude`. Never the word "approved".
- **Untrusted text.** A connection's name and the project's name are rendered as text and put into templates with a replacement FUNCTION (`.replace('{{name}}', () => name)`): a string replacement would interpret `$&`.
- **No test reaches production or Claude.** The browser flow checks where the consent redirect points before any navigation, and lets only the local origins through.
- **No form is added.** If one becomes necessary it is react-hook-form + Zod, never RHF `isDirty`.
- **Leaving.** Every link in the dialog opens a new tab (`target="_blank" rel="noopener noreferrer"`), so none can lose unsaved protocol text.
- **Settings-frame gate** covers `components/protocol/` and `components/user/`: no `ui/card`, no `ui/alert`, no literal with an all-sides border and a radius. No width, height or padding class on `DialogContent`; no height or text size on a `Button`.
- **Colour is never the only cue;** use existing tokens only, so `test/tokens.contrast.test.ts` does not change.
- **React Compiler:** no `try/finally` and no `throw` inside `try` in components or hooks; no refs read in render.
- **Nothing unused ships.** A helper may wait for its consumer until Task 4; from then on `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints` and `python3 scripts/fitness/check_copy_keys.py` show zero new findings.
- Dates: `formatCalendarDate` (UTC). Before each commit: `npm run typecheck && npm run lint`.
- No model names in commits, code or PRs. Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **The user allows the connection without ticking Edit** → the dialog says it can only read and gives the exact way to fix it. Test: Task 3.
2. **The user comes back from the Claude tab** → the state updates without a click. Test: Task 3.
3. **A project name with quotes, a line break, `{{id}}` or `$&`** → the copied request stays one readable line with the name intact. Test: Task 3.
4. **Unsaved protocol text while connecting** → still there after opening, following a link and closing. Tests: Tasks 3 (links) and 4.
5. **An old connection that expired or was revoked** → counts as none, never as connected. Test: Task 3.
6. **Several eligibility changes on one day** → the count is whole and the day is named once. Test: Task 1.
7. **Methods opened with an old protocol read in the cache, from before screening began** → it waits for the new read; the text is never shown or copied without the sentence. Test: Task 1.

## What Claude's official documentation says

All read on 2026-12-22. Re-read the first two before Task 3; if a label changed, change the copy and report it.

| Fact used here | Page | Page date |
|---|---|---|
| A link opens **Add custom connector** with name and address filled in: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=NAME&connectorUrl=ENCODED_URL`. The user still confirms; a signed-out user signs in first. Owners use the same parameters on `https://claude.ai/admin-settings/connectors` | <https://claude.com/docs/connectors/building/directory-vs-custom> | none shown |
| By hand: connectors page → **Add** → **Add custom connector** → address → **Continue** (if shown) → **Add** → **Connect** (if shown). Free, Pro, Max and Ultra users add their own; Free holds one custom connector. On Team and Enterprise an Owner adds it, then each member clicks **Connect** | <https://claude.com/docs/connectors/custom/add-unlisted> (`remote-mcp` redirects there) | none shown |
| Same steps, same plans, public HTTPS on port 443 only | <https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp> | 2026-12-19 |
| **Disconnect** and **Connect** are on the connector's page under `https://claude.ai/customize/connectors/yours`. A connected connector works on web, desktop and mobile | <https://claude.com/docs/connectors/getting-started> | none shown |
| Web and desktop are the primary path for custom connectors; installing on mobile is in beta. One added on web or desktop is on the phone at the next sign-in | <https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities> | 2026-12-19 |
| Prefilling a chat is documented only for the desktop app (`claude://claude.ai/new?q=`), not for the web | <https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link> | 2026-06-30 |

The steps that result:

| Where | One click | To confirm in Claude | To copy |
|---|---|---|---|
| Web | **Open Claude** | Continue or Add, Connect; then in prumo tick the box, Allow | nothing |
| Desktop app | the same link, in the browser; the connector then belongs to the account | the same | nothing |
| Phone | not offered as the way in: do it on a computer once | nothing on the phone, except signing in again | nothing |
| By hand, any | none | the same | the address |

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| C1 | The first step is the prefilled link; copying the address stays under it as the second way | The spec (6.8) starts with copying; the documented link removes the copy, the menu search and the paste. Both of the spec's elements remain | Reorder two elements |
| C2 | The menu path reads "Customize, then Connectors", not the spec's "Settings, Connectors" | It is where the documentation puts it today. Settings → Integrations and the how-to are corrected too | Copy |
| C3 | No detection of phone or plan. One line says what to do on a phone, one what an owner does | prumo cannot know the plan, and a guessed device hides the right line | Two lines of text for people who do not need them |
| C4 | The check runs when the dialog opens, when the tab comes back, and on the button. No polling | It covers the real path (Claude opens in another tab) at no standing cost | In two windows side by side one click is needed |
| C5 | With several connections, editing wins over reading, then the newest. Only that one is named; a link leads to Settings → Integrations | The question is "can my Claude edit?". A second list is ruled out | Someone with two apps reads about one |
| C6 | Only sign-in connections count, as the spec says; a line sends token users to Settings | A token with writing does not mean their Claude is connected | A token user reads "None yet" with the reason beside it |
| C7 | Connect is offered for `can_edit` (project managers), also while the start box shows and also in an archived project | Archiving is presentation, not access (`project_archive.py`): managers still edit and save there. A connection is for the account, not the project | One condition |
| C8 | The open state is `?connect=claude`, removed on close with `replace` | The start box's "Connect Claude" (`draft`, its R15) adds the param and keeps the others; it imports nothing from here | A shared link opens a dialog |
| C9 | One first request that reads, for everyone; a second that writes, only with editing. Each carries the project's name and id | A reading request alone would not show what editing is for. The id keeps Claude off a second project of the same name | Delete two copy keys |
| C10 | The requests ask Claude to show the text and save after a yes. prumo itself adds no such step | This is what the shipped guided prompt does (`prompts.py`), in the user's own words, editable before sending | Reword |
| C11 | Requests are copied, not opened in Claude | The web prefill is undocumented; the desktop scheme does nothing without the app | One paste |
| C12 | With editing the header button reads "Connected"; with read-only it stays "Connect my Claude" | Spec 6.8 | Copy |
| C13 | `MethodsView` also reads the protocol, for `screening_began_at` | `recorded_from` means something only against the start, which the Methods read lacks; only `draft` may change API types. Every member may read it | One more request on that view. Move the date into the Methods read later |
| C14 | Before screening begins there is no sentence. With no version at all it reads "not recorded" | Nothing to report in the first case; an unknown in the second, never "none" | Copy |
| C15 | The line gives each day once and the full count | Five agent writes in one day are five changes (spec 7), but the date five times is noise | Copy |
| C16 | CI's browser job gets `PUBLIC_API_URL` and `PUBLIC_APP_URL` | OAuth is off without the first. Without the second the consent redirect goes to the production site (`provider.py:68`, default in `config.py:54`) | Remove two lines and the test |
| C17 | Facts that hold an eligibility block (even with 0 changes) while the protocol read says screening has not begun are two reads out of step: loading while either is being fetched, the error with its retry once both have settled | The server gives null facts exactly when screening has not begun, so silence would be false | A retry button in a race that hardly happens |
| C18 | Connect comes before Versions. It is a button with its words from the smallest bar where it fits alone beside the pills (start at 70rem, Task 5 measures); Versions joins it from 90rem. Below 70rem both are items of "More actions", Connect first. For a member who gets no Connect, Versions keeps 68rem. This replaces `board`'s B25 | Measured in Task 5 on a touch screen with the pills: Connect alone meets them at 1,104px and fits at 1,120px (70rem); both together meet them at 1,408px with "Versions v10" and at 1,424px with "Versions v100", and fit at 1,440px (90rem). Connecting is the step a new user must find; Versions is one click further | Change two widths |
| C19 | Focus after closing: opened from the bar or the menu, it goes to whichever of the two is drawn; opened by a link elsewhere (the start box), back to that control | Same rule as Versions; the dialog has no trigger of its own | One handler |

## File Structure

| File | Task | Responsibility |
|---|---|---|
| `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts` | 1 | the sentence |
| `frontend/components/reporting/ReportingTab.tsx` | 1 | one-line swap to `viewFromUrl`, once `board` is in the branch |
| `frontend/components/reporting/MethodsView.tsx` | 1 | reads the start of screening |
| `frontend/lib/reporting/__tests__/methodsText.test.ts`, `frontend/components/reporting/__tests__/MethodsView{,.copyFailure}.test.tsx` | 1 | tests |
| `frontend/lib/copy/{oauthConsent,personalAccessTokens}.ts`, `frontend/test/pages/OAuthConsent.test.tsx`, `frontend/test/components/McpClientSnippetSelector.test.tsx` | 2 | true words on the consent page and in Settings |
| new `frontend/lib/mcp/claudeConnection.ts` + `__tests__/claudeConnection.test.ts` | 3 | pure: access from rows, links, requests |
| new `frontend/lib/mcp/serverUrl.ts`; `frontend/components/user/McpClientSnippetSelector.tsx` | 3 | the one place that builds the MCP address |
| `frontend/hooks/user/useOAuthConnections.ts`, `frontend/components/user/CopyBlock.tsx`, `frontend/lib/copy/connectedApps.ts` | 3 | two options on the read; a prose look; the copy |
| new `frontend/components/protocol/ConnectClaudeDialog.tsx` + `__tests__/ConnectClaudeDialog.test.tsx` | 3 | the dialog |
| `frontend/components/protocol/ProtocolHeaderActions.tsx`, `frontend/hooks/protocol/headerFocus.ts`, new `__tests__/ProtocolHeaderActions.connect.test.tsx` | 4 | the button, its menu item, where focus goes |
| `frontend/test/mocks/server.ts`, `frontend/components/protocol/__tests__/ProtocolPage.test.tsx` (one assertion) | 4 | a default empty answer for the connections read |
| new `frontend/e2e/flows/protocol-connect.ui.e2e.ts`, `.github/workflows/ci.yml` (two env lines), `docs/how-to/connect-an-ai-agent.md`, `docs/README.md` (one row) | 5 | browser proof and docs |

**Overlap with `board` and `draft`** (their plans were read): one file, `ProtocolPage.test.tsx`, which `board` owns. The change here is one assertion in the case "only offers Versions, and only once a version exists", far from the cases `board` adds; this slice, merging second, resolves it. Beyond the document plan's list this slice also touches `hooks/user/useOAuthConnections.ts`, `hooks/protocol/headerFocus.ts`, `components/user/{CopyBlock,McpClientSnippetSelector}.tsx`, `lib/copy/personalAccessTokens.ts`, `lib/mcp/*`, `test/mocks/server.ts`, `ci.yml` and `docs/README.md`; no sibling lists them.

**Also shared with `board`:** `ProtocolHeaderActions.tsx`. `board` changes how the missing total is drawn: below 25rem of bar it is the first item of "More actions", measured like Versions. Task 4 takes the total into its one foldable list.

### Spec corrections (the controller commits them with this plan; no seat edits the spec)

- §4, under the heading: "This is the state before the slices `versions` and `document`; the files and routes named here were replaced by them."
- §6.8 items 1 and 2 become: "**Open Claude**: a link that opens Claude's *Add custom connector* with prumo's name and address filled in; the address can also be copied, for adding it by hand (Customize, Connectors, Add custom connector)." and "Sign in to prumo and tick **Edit project setup**. On a Team or Enterprise plan an owner adds the connector first."
- §6.8 item 4: "A ready first request naming this project, with a copy button; a second one that writes, once editing is allowed."
- §6.9, last line: no edit here; `board` amends it.

---

### Task 1: The Methods sentence

**Files:**
- Modify: `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts`, `frontend/components/reporting/MethodsView.tsx`
- Test: `frontend/lib/reporting/__tests__/methodsText.test.ts`, `frontend/components/reporting/__tests__/{MethodsView,MethodsView.copyFailure}.test.tsx`

**Interfaces:**
- Consumes: `facts.eligibility_changes_after_screening: {count, dates, recorded_from} | null`; `useProtocolRead(projectId)` from `hooks/protocol/useProtocolDocument.ts`, whose data has `screening_began_at: string | null`. It refetches on mount and on focus.
- Produces: `buildMethodsText(facts: MethodsFacts, aiText: string, screeningBeganAt: string | null): string`. The new line comes after the reviewer lines and before retrieval. `screeningBeganAt` may be null only when the facts are null; `MethodsView` holds the text back otherwise (C17).

With `P` = "Changes to eligibility (criteria and PICOTS) after screening began":

| Facts | Line |
|---|---|
| `null` (screening has not begun) | no line |
| `recorded_from` null | `P: not recorded.` |
| count 0 | `P: none.` |
| count 1 | `P: 1 change, on Dec 5, 2026.` |
| count n | `P: 3 changes, on Dec 5, 2026; Dec 9, 2026.` (each day once, oldest first) |
| `recorded_from` later than the start, count 0 | `P: none recorded. Changes before Dec 4, 2026 were not recorded.` |
| `recorded_from` later than the start, count 1 or n | the counted line, then ` Changes before Dec 4, 2026 were not recorded.` |

- [ ] **Step 1: Write the failing tests.** Add `eligibility_changes_after_screening: null` to `FACTS` in `methodsText.test.ts` and pass `null` as third argument in the existing calls.

```ts
// methodsText.test.ts
const BEGAN = '2026-11-20T10:00:00Z';
const line = (count: number, dates: string[], recorded_from: string | null, began: string | null = BEGAN) =>
  buildMethodsText({...FACTS, eligibility_changes_after_screening: {count, dates, recorded_from}} as MethodsFacts, NO_AI, began)
    .split('\n').find((l) => l.startsWith('Changes to eligibility'));
const P = 'Changes to eligibility (criteria and PICOTS) after screening began: ';
const EARLY = '2026-11-01T00:00:00Z', LATE = '2026-12-04T09:00:00Z';

it.each([
  ['none', 0, [], EARLY, 'none.'],
  ['one', 1, ['2026-12-05T09:00:00Z'], EARLY, '1 change, on Dec 5, 2026.'],
  ['several, a shared day named once', 3, ['2026-12-05T09:00:00Z', '2026-12-05T11:00:00Z', '2026-12-09T09:00:00Z'], EARLY, '3 changes, on Dec 5, 2026; Dec 9, 2026.'],
  ['history starts late, none', 0, [], LATE, 'none recorded. Changes before Dec 4, 2026 were not recorded.'],
  ['history starts late, one', 1, ['2026-12-05T09:00:00Z'], LATE, '1 change, on Dec 5, 2026. Changes before Dec 4, 2026 were not recorded.'],
  ['history starts late, several', 2, ['2026-12-05T09:00:00Z', '2026-12-09T09:00:00Z'], LATE, '2 changes, on Dec 5, 2026; Dec 9, 2026. Changes before Dec 4, 2026 were not recorded.'],
  ['no history', 0, [], null, 'not recorded.'],
])('eligibility changes: %s', (_n, count, dates, from, tail) => expect(line(count, dates, from)).toBe(P + tail));
it('history that starts at the very moment screening began is complete', ...)   // line(0, [], BEGAN) → P + 'none.'
it('compares moments, not text', ...)   // recorded_from '2026-11-20T10:00:00.000000+00:00' equals BEGAN → P + 'none.'
it('says nothing before screening begins', ...)   // facts null → undefined
it('never says when screening began, nor anything about decisions or people', ...)
  // for every row above: not.toContain('Nov 20, 2026'); not.toMatch(/decision|reviewer|record(s)? screened|by /i)

// MethodsView.test.tsx: a default handler GET */api/v1/projects/:projectId/protocol → protocolReadWith({}) with screening_began_at set
it('states the eligibility changes, comparing the history with the start of screening', ...)
it('shows an error with a retry, and no copy button, when the start of screening cannot be read', ...)   // protocol 500
it('claims nothing about eligibility while the start of screening is loading', ...)   // protocol pending: role=status, no text
it('waits when the cached protocol is older than the start of screening', ...)
  // seed protocolKeys.document('p1') with screening_began_at null; facts report 1 change; the protocol answer is held back:
  // role=status, no text, no copy button; release it with the date: the sentence is there
it('two settled reads that disagree are an error with a retry that reads both again', ...)
  // facts report 1 change, protocol answers null: 'Try again', no copy button; both routes called again on click
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/reporting frontend/components/reporting`. Expected: the new cases FAIL (`undefined` instead of the line).
- [ ] **Step 3: Implement** `eligibilityLines(facts, screeningBeganAt): string[]` in `methodsText.ts`. Compare with `Date.parse`. Keys in `reporting`: `mEligibilityUnrecorded`, `mEligibilityNone`, `mEligibilityNoneRecorded`, `mEligibilityOne`, `mEligibility`, `mEligibilityBefore`, each a whole sentence. In `MethodsView`, `useProtocolRead(projectId)` joins the three reads in the error, retry and loading conditions. With `apart = facts.data.eligibility_changes_after_screening !== null && protocol.data.screening_began_at === null`: loading while `facts.isFetching || protocol.isFetching`, else the same `ErrorState`, whose retry then refetches both. Give `MethodsView.copyFailure.test.tsx` the same handler. Update the header comment of both source files. When the branch holds `board` (`viewFromUrl` in `components/layout/sectionViews.ts`), `ReportingTab` uses `viewFromUrl(views, searchParams)` for `active`, with `ReportingTab.test.tsx` unchanged and green, and `defaultSectionView` loses its `export` if knip then reports it; if this task runs before the rebase, make this swap in Task 4's commit.
- [ ] **Step 4: Run** Step 2 again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(reporting): say how often eligibility changed after screening began`

---

### Task 2: True words where access is given

**Files:**
- Modify: `frontend/lib/copy/{oauthConsent,personalAccessTokens}.ts`
- Test: `frontend/test/pages/OAuthConsent.test.tsx`, `frontend/test/components/McpClientSnippetSelector.test.tsx`

**Interfaces:** none new. The page's behaviour does not change: the box "Edit project setup" stays separate, offered only when the app asked for it, and unticked.

- [ ] **Step 1: Write the failing tests**

```tsx
// OAuthConsent.test.tsx
it('says protocol edits apply at once and only forms wait for a manager', async () => {
  renderAt(`?request=${ID}`);
  const box = await screen.findByRole('checkbox', {name: 'Edit project setup'});
  expect(box).not.toBeChecked();
  expect(box).toHaveAccessibleDescription(
    'Works only in projects you manage. Changes to the protocol and project details apply at once; each protocol change is saved as a version you can restore. Changes to extraction forms stay a draft until a manager publishes them in prumo.');
  expect(screen.queryByText(/nothing goes live/i)).toBeNull();
});

// McpClientSnippetSelector.test.tsx
it('claude-ai: names the menu Claude has today', ...)   // instruction contains 'Customize > Connectors', not 'Settings > Connectors'
```

- [ ] **Step 2: Run** `npx vitest run frontend/test/pages/OAuthConsent.test.tsx frontend/test/components/McpClientSnippetSelector.test.tsx`. Expected: 2 failed.
- [ ] **Step 3: Change the copy.** `oauthConsent.editHint` is the text above. `personalAccessTokens.instructionClaudeAi`: "In claude.ai, open Customize > Connectors, choose Add, then Add custom connector, and paste this URL. No token: you allow access in prumo. Claude Desktop and the mobile app get the connector from your account." Then `grep -rn "nothing goes live\|Settings > Connectors\|Settings → Connectors" "$WT/frontend" "$WT/docs"`: outside `docs/superpowers/` only the how-to may remain (Task 5).
- [ ] **Step 4: Run** Step 2 again. Expected: PASS.
- [ ] **Step 5: Commit** `fix(oauth): say that protocol edits apply at once`

---

### Task 3: The dialog

**Files:**
- Create: `frontend/lib/mcp/claudeConnection.ts`, `frontend/lib/mcp/serverUrl.ts`, `frontend/components/protocol/ConnectClaudeDialog.tsx`
- Modify: `frontend/hooks/user/useOAuthConnections.ts`, `frontend/components/user/{CopyBlock,McpClientSnippetSelector}.tsx`, `frontend/lib/copy/connectedApps.ts`
- Test: `frontend/lib/mcp/__tests__/claudeConnection.test.ts`, `frontend/components/protocol/__tests__/ConnectClaudeDialog.test.tsx` (MSW)

**Interfaces:**
- Consumes: `OAuthConnectionRead` (`id, client_name, scope: 'read' | 'read_write', ai_run, status: 'active' | 'expired' | 'revoked', created_at, last_used_at, expires_at`), `CopyBlock({label, code, copyAriaLabel})`, `relativeTime`, `formatCalendarDate`, `getApiBaseUrl`.
- Produces:

```ts
// lib/mcp/serverUrl.ts
export function mcpServerUrl(): string;                       // `${getApiBaseUrl()}/mcp`; McpClientSnippetSelector uses it too
// lib/mcp/claudeConnection.ts: pure
export type ConnectionAccess = {kind: 'none'} | {kind: 'read' | 'edit'; connection: OAuthConnectionRead};
export function connectionAccess(rows: readonly OAuthConnectionRead[]): ConnectionAccess;   // active only; edit first, then newest created_at
export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors/yours';
export function addConnectorUrl(serverUrl: string, forOwner: boolean): string;
export function requestText(template: string, project: {id: string; name: string}): string;
// hooks/user/useOAuthConnections.ts: ConnectedAppsGroup keeps calling it with no argument
export function useMyOAuthConnections(options?: {enabled?: boolean; live?: boolean});
  // live: refetchOnMount 'always' and refetchOnWindowFocus 'always'
// components/user/CopyBlock.tsx: `prose?: boolean`: UI font, wraps between words; default look unchanged
<ConnectClaudeDialog project={{id: string; name: string}} open onOpenChange={(open: boolean) => void} onCloseAutoFocus?={(event: Event) => void} />
```

- [ ] **Step 1: Write the failing tests**

```ts
// claudeConnection.test.ts
it('an expired or revoked connection is none', ...)
it('editing wins over a newer read-only one; among equals the newest', ...)
it('builds the documented link', () => {
  expect(addConnectorUrl('https://api.test/mcp', false)).toBe(
    'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=prumo&connectorUrl=https%3A%2F%2Fapi.test%2Fmcp');
  expect(addConnectorUrl('https://api.test/mcp', true)).toMatch(/^https:\/\/claude\.ai\/admin-settings\/connectors\?modal=/);
});
it('keeps a hostile project name on one line and intact', () => {
  expect(requestText('Read "{{name}}" (project id {{id}}).', {id: 'p1', name: 'A "b"\n {{id}} $& c'}))
    .toBe('Read "A \'b\' {{id}} $& c" (project id p1).');
});

// ConnectClaudeDialog.test.tsx; `connections(rows)` stubs GET */api/v1/me/oauth-connections; VITE_API_URL https://api.test
it('none: offers the prefilled link, the address to copy, the box to tick and the owner link', ...)
  // link 'Open Claude' href === addConnectorUrl(...); Copy address writes 'https://api.test/mcp'; text 'Edit project setup'
it('editing: names the connection, hides the set-up steps and offers two requests with the project name', ...)
  // 'Claude can read and edit.'; no 'Open Claude'; each Copy button writes a text containing 'Heart failure' and the id
it('read-only: says so, how to fix it, and offers only the request that reads', ...)
  // link 'Open my connectors' → CLAUDE_CONNECTORS_URL; words Disconnect, Connect, Edit project setup; one request
it('shows the name the app gave itself as text and claims no product', ...)
  // client_name '<b>Cursor</b> $&' appears literally in the status
it('checks again when the window comes back, and the steps give way to the result', ...)
  // first answer [], then an editing row; focusManager.setFocused(false) then (true); reset to undefined after
it('the button checks again and stays where it was, with focus', ...)   // none → edit through click; button is document.activeElement
it('checking is announced and is not shown as none', ...)               // delayed first answer: 'Checking…' in role=status, no 'None yet'
it('a failed check says so and offers another try, also after an earlier success', ...)
  // 500: 'Could not check the connection.'; the previous 'can read and edit' line is not shown; the button works
it('says what a write becomes and where to see it', ...)                // text names 'Versions' and 'Written by an AI agent'
it('sends other apps to Settings, Integrations', ...)                   // that link's href is '/settings?tab=integrations', in the three states
it('every link opens a new tab', ...)                                   // all role=link: target _blank, rel noopener noreferrer
it('never says approved', ...)                                          // in the three states
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/mcp frontend/components/protocol/__tests__/ConnectClaudeDialog.test.tsx`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement the helpers.** `requestText` collapses whitespace in the name to one space, trims, turns `"` into `'`, and fills both placeholders in ONE pass (`template.replace(/\{\{(name|id)\}\}/g, (_, key) => …)`), so a name holding `{{id}}` is not filled again.
- [ ] **Step 4: Implement the dialog.** `Dialog` size `md`; an inner body component mounted only while open calls `useMyOAuthConnections({live: true})`. Order in the body:
  1. **Set-up steps** (`<ol>`), when the access is none, also when the first check failed. Not while the first check runs.
  2. **Status**, always at the same place in the tree: a persistent `role="status"` line, and **Check the connection** (`outline`, `sm`; `aria-disabled` and no second request while checking, so focus stays). A small `Check` icon goes with editing, an `Info` icon with read-only; the words carry the meaning.
  3. **First requests**, one `CopyBlock prose` each.
  4. **What a write becomes**, and the other-apps line with a link to `/settings?tab=integrations`.

  The status reads, in this order: fetching with no data → checking; `isError` → failed; else by access. Links that act as buttons are `<Button asChild size="sm">` with an `<a>`; "Open Claude" is the one filled button, and no other is. No footer: the corner close is enough. Exact copy (`connectedApps`):

| Key | Text |
|---|---|
| `claudeTitle` | Connect my Claude |
| `claudeDescription` | Use your own Claude account to read this protocol and help you write it. |
| `claudeStepAdd` | Add prumo in Claude |
| `claudeStepAddBody` | Claude opens in a new tab with the name and address filled in. Choose Continue or Add, then Connect. |
| `claudeOpen` | Open Claude |
| `claudeByHand` | Or add it yourself: in Claude, open Customize, then Connectors, choose Add, then Add custom connector, and paste this address. |
| `claudeAddress` / `claudeCopyAddress` | prumo address / Copy address |
| `claudeTeam` / `claudeTeamLink` | On a Team or Enterprise plan, an owner adds prumo first; then you choose Connect in your connectors. / Open the owner's page |
| `claudePhone` | On a phone: do this once on a computer. The Claude app has it the next time you sign in there. |
| `claudeStepAllow` | Sign in to prumo and tick "Edit project setup" |
| `claudeStepAllowBody` | prumo asks what Claude may do. The box starts empty. Without it, Claude can read but not write. |
| `claudeStepBack` | Come back to this page |
| `claudeStepBackBody` | It checks the connection by itself. |
| `claudeStatusHeading` | Connection |
| `claudeCheck` / `claudeChecking` / `claudeCheckFailed` | Check the connection / Checking… / Could not check the connection. |
| `claudeNone` | None yet. |
| `claudeEdit` / `claudeRead` | {{name}} can read and edit. / {{name}} can only read. |
| `claudeSince` | Connected {{from}}. Access ends {{to}}. |
| `claudeReadFix` / `claudeReadFixLink` | To let it edit: open your connectors in Claude, select prumo, choose Disconnect, then Connect, and tick "Edit project setup". / Open my connectors |
| `claudeRequestsHeading` / `claudeCopyRequest` | Try a first request / Copy request: {{label}} |
| `claudeAskMissingLabel` | See what is missing |
| `claudeAskMissing` | Use prumo. Read the protocol of my project "{{name}}" (project id {{id}}) and tell me in plain words what is still missing. Do not change anything. |
| `claudeAskDraftLabel` | Write the question and criteria |
| `claudeAskDraft` | Use prumo. Help me write the review question and the eligibility criteria of my project "{{name}}" (project id {{id}}). Ask me one thing at a time, show me the full text, and save it after I say yes. |
| `claudeWrites` | What Claude writes is saved at once as a new version. In Versions it reads "Written by an AI agent", with the name of the connection, and you can restore an earlier version. |
| `claudeOther` / `claudeOtherLink` | Another app, or a personal access token? Those are not checked here. / Settings, Integrations |

  Beside `claudeSince`, reuse `lastUsed` and `neverUsed`. Do not list connections and do not offer revoke here.
- [ ] **Step 5: Run** Step 2 again, then `npx vitest run frontend/test/components frontend/test/hooks/useOAuthConnections.test.tsx` (pins: Settings unchanged). Expected: PASS.
- [ ] **Step 6: Commit** `feat(protocol): connect my Claude, with a check and first requests`

---

### Task 4: The button in the header

**Files:**
- Modify: `frontend/components/protocol/ProtocolHeaderActions.tsx`, `frontend/hooks/protocol/headerFocus.ts`, `frontend/test/mocks/server.ts`, `frontend/components/protocol/__tests__/ProtocolPage.test.tsx` (one assertion)
- Test: `frontend/components/protocol/__tests__/ProtocolHeaderActions.connect.test.tsx`

**What the file does today** (`553d1919`). `menu: HeaderAction[]` holds Copy and Export, always in "More actions", and is empty while the start box shows (`starting`). Versions is apart: a button with `hidden @[68rem]/headerbar:inline-flex`, and a menu item only when `measureVersions` finds the button not drawn as the menu opens (the menu is portaled, so no container query reaches it). The trigger is rendered when there is any menu item or a version. Order: total, Versions, menu, Save. `board` then adds the total as a folded item (`id="protocol-missing-total"`, `hidden @[25rem]/headerbar:inline-flex`, first in the menu, no return of focus when chosen). `VersionsDialog` returns focus through `focusVersionsControl()`.

**Interfaces:**
- Consumes: `doc.projectId`, `doc.ledger.read.can_edit`; `useMyOAuthConnections`, `connectionAccess`, `ConnectClaudeDialog`; `isShown` from `headerFocus.ts`.
- Produces: the search param contract `?connect=claude` (C8). In `headerFocus.ts`: `CONNECT_BUTTON_ID = 'protocol-connect-button'` and `focusConnectControl(): void`; it and `focusVersionsControl` share one private "first drawn of these ids" helper.

| Width of the bar (`headerbar`) | Missing total (`board`) | Connect | Versions |
|---|---|---|---|
| below 25rem (400px) | menu, first | menu | menu |
| 25rem to 70rem | bar | menu | menu |
| 70rem to 90rem | bar | button with its words | menu |
| from 90rem (1,440px) | bar | button with its words | button |

Without Connect (not a manager): Versions is a button from 68rem, as today. 70rem is the starting value; Task 5 measures it.

- [ ] **Step 1: Write the failing tests.** Add `http.get('*/api/v1/me/oauth-connections', () => HttpResponse.json({ok: true, data: []}))` to the default handlers. Mount `ProtocolPage` as `ProtocolPage.test.tsx` does (slot probe, `HeaderActionsProvider`, `MemoryRouter`, location probe, `createProtocolServer`), with its `.hidden {display: none}` style to simulate a folded bar.

```tsx
it('a manager opens it from the button, and from the menu when the bar has folded the button', ...)   // heading 'Connect my Claude'
it('is offered once: not in the menu while the button is drawn', ...)
it('folded, the menu reads: missing total, Connect, Versions, Copy, Export', ...)
it('Versions waits for 90rem beside Connect, and keeps 68rem for a member who has no Connect', ...)   // class names; jsdom sees no container query
it('a member who is not a manager sees nothing, asks the server nothing and cannot open it by link', ...)
  // can_edit false, ?tab=protocol&connect=claude: no button, no item, no dialog, 0 connection requests
it('is there while the start box shows, with and without a version', ...)            // folded too: 'More actions' holds it
it('reads Connected only when a connection can edit', ...)
  // edit → 'Connected'; read, expired, and a failed read → 'Connect my Claude'
it('changes to Connected when the dialog finds the connection', ...)                 // one cache, two readers
it('?connect=claude opens it; closing removes only that param and adds no history entry', ...)
  // ?tab=protocol&section=methods&connect=claude → after Escape ?tab=protocol&section=methods, navigation type REPLACE
it('does not scroll the document when it opens or closes', ...)                       // scrollIntoView not called again
it('gives focus back to the button, or to More actions when it was opened there', ...)
it('gives focus back to a control elsewhere that opened it by the address', ...)       // a probe button that sets the param
it('unsaved text and start-box text are still there after opening and closing', ...)
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol/__tests__/ProtocolHeaderActions.connect.test.tsx`. Expected: FAIL, no such button.
- [ ] **Step 3: Implement.**
  - The total, Connect and Versions become ONE list of foldable actions, `{action: HeaderAction, buttonId, buttonClass}`, with one measure on open that stores the folded ids, and one map to menu items. Do not write a second copy of the fold logic; keep the total's own look and its rule on focus. Class names stay whole literals: Connect `hidden @[70rem]/headerbar:inline-flex`; Versions `hidden @[90rem]/headerbar:inline-flex` when Connect is offered, else `hidden @[68rem]/headerbar:inline-flex`. Buttons in order: total, Connect, Versions, menu, Save. Menu items: what is folded, in that order, then Copy, Export.
  - Connect exists when `canEdit`, `starting` included. Label from new keys `claudeButton` "Connect my Claude" and `claudeConnected` "Connected"; icon `Plug` or `Check`. `useMyOAuthConnections({enabled: canEdit})`.
  - The trigger must never open an empty menu. When Copy and Export are absent (`starting`), it takes `@[90rem]/headerbar:hidden` if Versions is offered, else `@[70rem]/headerbar:hidden` (only a manager sees the start box, so Connect is always there). This also removes today's empty menu on a wide bar for a start box with a version.
  - `open = canEdit && params.get('connect') === 'claude'`. Opening and closing go through the functional `setSearchParams` with `{replace: true}`, setting or deleting only `connect`. `ProtocolDocument` scrolls on the VALUE of `section`, so this moves nothing. A ref remembers that the header opened it; only then does `onCloseAutoFocus` prevent the default and call `focusConnectControl()`.
  - Rewrite the two comments at the top of the file: they still describe the older fold.
  - In `ProtocolPage.test.tsx`, case "only offers Versions, and only once a version exists": the line that expects no "More actions" goes (Connect is in it on a phone); its other lines stay.
- [ ] **Step 4: Run** `npm run test:run && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_ui_primitives.py && python3 scripts/fitness/check_button_scale.py && python3 scripts/fitness/check_react_query_keys.py`. Expected: green, zero findings, no other shipped test changed.
- [ ] **Step 5: Commit** `feat(protocol): the connect button in the protocol header`

---

### Task 5: In the browser, documented, every gate

**Files:**
- Create: `frontend/e2e/flows/protocol-connect.ui.e2e.ts`
- Modify: `.github/workflows/ci.yml` (job `frontend-e2e-ephemeral`, `env`: `PUBLIC_API_URL: http://127.0.0.1:8000` and `PUBLIC_APP_URL: http://127.0.0.1:8080`, the values of `E2E_API_URL` and `E2E_FRONTEND_URL`), `docs/how-to/connect-an-ai-agent.md`, `docs/README.md`

**Interfaces:** consumes the finished page. The file name puts the flow in the `local-ui` project.

- [ ] **Step 1: Write the flow.** Serial. Each test makes its project through "New Project" and removes it in `finally`, as `protocol.ui.e2e.ts` does (copy the small helpers it does not export). Except in the first test, connections are stubbed with `page.route('**/api/v1/me/oauth-connections', …)`.

  **The guard of the first test, before any browser navigation to the OAuth routes** (`page.route` does not see redirect hops, so blocking alone is not enough):

```ts
const discovery = await request.get(`${env.apiUrl}/.well-known/oauth-authorization-server`);
test.skip(!discovery.ok() && !process.env.CI, 'OAuth is off: set PUBLIC_API_URL and PUBLIC_APP_URL on the backend');
expect(discovery.ok(), 'OAuth must be on in CI').toBeTruthy();
const {issuer} = await discovery.json();
expect(new URL(issuer).origin).toBe(new URL(env.apiUrl).origin);
// POST {apiUrl}/register {redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude e2e', token_endpoint_auth_method: 'none'}
const answer = await request.get(authorizeUrl, {maxRedirects: 0});   // response_type=code, client_id, redirect_uri, code_challenge,
  // code_challenge_method=S256, scope='read write', resource=`${new URL(issuer).origin}/mcp`, state
const consentUrl = new URL(answer.headers()['location']);
expect(consentUrl.origin, 'consent must open on the frontend under test: check PUBLIC_APP_URL').toBe(new URL(env.frontendUrl).origin);
// context.route('**/*'): the frontend, API and Supabase origins continue; https://claude.ai is fulfilled with an empty page; all else aborts.
// Only then: second page.goto(consentUrl.href)
```

```ts
test('allow with the box ticked on the real consent page, and the protocol page says Connected', ...)
  // guard; the dialog is open on the first page; on the consent page the box is unticked; tick it; Allow;
  // back on the first page Check: 'Claude e2e can read and edit.', header 'Connected';
  // finally DELETE /api/v1/me/oauth-connections/{id} for each active row named 'Claude e2e'
test('none and read-only, by keyboard alone', ...)           // open, Tab to every control, Escape returns focus to the button
test('the bar holds everything at each width', ...)
  // project name of 62 characters, unsaved edits, connections none ('Connect my Claude' is the longest label); then connected.
  // The pills of `board` are present. Set the BAR's width, not the window's: viewport = target + (innerWidth - bar width), rail open
  // where the shell shows it. Targets: 360, 399, 400, 768, 1088, 1119, 1120, 1408, 1439, 1440, 1600; with hasTouch (larger buttons) also
  // 400, 768, 1120, 1408 and 1440, with "Versions v100". Expect the table of Task 4 at each. Once as a reviewer at 1088: Versions drawn, no Connect.
  // At each: the header's scrollWidth <= clientWidth; no two visible controls of the header overlap; each lies inside the header
  // with its text not cut (scrollWidth <= clientWidth); the menu offers exactly what is not drawn. Same with the start box: no empty menu.
test('a phone: the menu opens it, no sideways scroll, 44px targets', ...)
  // 360 × 740, isMobile, hasTouch; scrollWidth <= innerWidth in the three states; each visible button, link-button and menu item has a
  // hit box >= 44 (count the ::after box of ui/touch.ts); after Escape focus is on 'More actions'
test('axe is clean in light and dark, in the three states and on the consent page', ...)   // the consent read stubbed
test('Methods shows the sentence', ...)   // stub the methods and protocol reads: several changes, history that starts late
```

  **Fixing the two widths:** first measure Connect alone at 68rem and up in steps of 1rem and take the smallest that holds in every state above, touch included; if it is not 70rem, use it. If both together fail at 88rem with touch (they did: 90rem), raise Versions in the same steps. Change the classes, the trigger's rule, the comment, the table of Task 4, C18 and this test together, and report the measured pixels. Do not shorten the label and do not draw it as an icon.
- [ ] **Step 2: Run it against this worktree's servers.** Copy the root `.env` and `backend/.env` from the main checkout. Pick two free ports and pass to the backend process `PUBLIC_API_URL=http://127.0.0.1:<api port>`, `PUBLIC_APP_URL=http://127.0.0.1:<vite port>` and the Vite origin in `CORS_ORIGINS` (the copied file names other ports), to Vite `VITE_API_URL`, and to Playwright the same two origins as `E2E_API_URL` and `E2E_FRONTEND_URL`, spelled with `127.0.0.1` everywhere. Then `npx playwright test frontend/e2e/flows/protocol-connect.ui.e2e.ts --project=local-ui`. The first test must run, not skip. See the guard work once: start the backend with `PUBLIC_APP_URL=http://127.0.0.1:9`; the test must fail with the PUBLIC_APP_URL message and open no page there. Then run `protocol.ui.e2e.ts` and `protocol-board.ui.e2e.ts` as regression. Stop only the servers you started.
- [ ] **Step 3: Look at it** with the `design-review` skill: the dialog in its states, and the header at 1680, 1440, 1024 and 360, light and dark. The bar should read calmly: Save stays the only filled button.
- [ ] **Step 4: Update the how-to.**
  - The Claude section becomes "Connect your Claude (web, desktop, phone)" and starts at Protocol → **Connect my Claude**: open Claude, tick **Edit project setup**, come back. Then by hand (Customize → Connectors), Team or Enterprise (owner first), phone (computer first). Fix the one link to the old heading, at the top of the file; keep no old anchor.
  - **Edit project setup**: protocol and project details apply at once, each protocol change is a version; extraction forms stay a draft until a manager publishes. Remove the sentence that says every edit stays a draft.
  - Who sees the button (project managers); others connect from Settings → Integrations and can read.
  - A new "What it looks like in prumo" paragraph: Versions shows "Written by an AI agent", the connection's name and yours ("Claude for Ana"), writes at most ten minutes apart as one entry, and Restore. Text you have not saved is kept; if Claude changed the same field, the page asks which to keep.
  - One troubleshooting row: "Claude can read but not edit" → Disconnect, Connect, tick the box.
  - Link the Claude pages of this plan's table. Set `last_reviewed`. The `docs/README.md` row also mentions connecting Claude without a token.
- [ ] **Step 5: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build
npx knip --no-tag-hints && npx knip --production --no-tag-hints
bash scripts/fitness/run_all.sh && bash scripts/docs/check-frontmatter.sh
npx -y cspell@8.17.5 --config .github/cspell.json docs/how-to/connect-an-ai-agent.md docs/README.md
git diff --exit-code origin/dev...HEAD -- frontend/types/api backend && test -z "$(git status --porcelain -- frontend/types/api backend)"
```

  Expected: all green, no diff. Known local-only failures are in the `document` ledger.
- [ ] **Step 6: Commit** `test(protocol): connecting Claude in the browser; how-to from the protocol page`

**After release, one check by a person** (no agent adds connectors to a real account): from the live page, Open Claude → the dialog is prefilled → Connect → box → Allow → the page says Connected → send the first request. claude.ai cannot be automated here and does not reach a local address, so this is the only proof of the link itself.

---

## Spec → tests

Files: `Text` = `methodsText.test.ts`, `Meth` = `MethodsView.test.tsx`, `Cons` = `OAuthConsent.test.tsx`, `Conn` = `claudeConnection.test.ts`, `Dlg` = `ConnectClaudeDialog.test.tsx`, `Head` = `ProtocolHeaderActions.connect.test.tsx`, `E2E` = `protocol-connect.ui.e2e.ts`.

| Must be shown | Test |
|---|---|
| Copy the address; add it in Claude; owner first on Team or Enterprise (6.8) | `Dlg`: "none: offers the prefilled link…"; `Conn`: "builds the documented link" |
| None | `Dlg`: "none: …"; `Conn`: "an expired or revoked connection is none" |
| Read-only, with how to fix it | `Dlg`: "read-only: says so, how to fix it…" |
| Editing | `Dlg`: "editing: names the connection…"; `E2E`: "allow with the box ticked…" |
| Checking (6.9) | `Dlg`: "checking is announced and is not shown as none" |
| Failed check | `Dlg`: "a failed check says so and offers another try…" |
| The connection's own name, no product claimed | `Dlg`: "shows the name the app gave itself…" |
| A ready request naming this project, with a copy button | `Dlg`: "editing: …"; `Conn`: "keeps a hostile project name…" |
| Hidden for non-managers | `Head`: "a member who is not a manager sees nothing…" |
| "Connected" only with editing | `Head`: "reads Connected only when a connection can edit" |
| Says that a write becomes a version | `Dlg`: "says what a write becomes and where to see it" |
| How the write looks in Versions | shipped: `VersionsDialog.test.tsx` "words every origin as what happened…", "opens a group to its single writes" |
| Consent text corrected, box unticked | `Cons`: "says protocol edits apply at once…"; `E2E`: first test |
| Other clients go to Settings → Integrations | `Dlg`: "sends other apps to Settings, Integrations" |
| Methods: zero, one, several, before a date not recorded, no history | `Text`: "eligibility changes: %s" |
| Methods never silent about a change it cannot place | `Meth`: "waits when the cached protocol is older…", "two settled reads that disagree…" |
| Methods never reveals reviewers' work (6.7) | `Text`: "never says when screening began…" |
| Phone header folds Connect; 360 px; 44 px | `Head`: "a manager opens it from the button, and from the menu…"; `E2E`: "the bar holds everything at each width", "a phone: …" |
| The start box can open the dialog (6.3) | `Head`: "?connect=claude opens it…", "gives focus back to a control elsewhere…" |
| Keyboard, contrast, axe | `E2E`: "none and read-only, by keyboard alone", "axe is clean…"; existing `tokens.contrast.test.ts` |
