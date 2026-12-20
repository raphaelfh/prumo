---
status: draft
last_reviewed: 2026-12-20
owner: '@raphaelfh'
---

# Roadmap slice `routing` — one project-section resolver Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One pure function decides which project section the URL names. `useShellLocation` and `ProjectContext` both call it, `ProjectContext.activeTab` is derived from `searchParams` (no state, no render-time sync, no URL-writing effect), the dead `setActiveTab`/`changeTab` and both private section lists are deleted, and `docs/ROADMAP.md` records the roadmap and its deferred non-goals.

**Architecture:** New `frontend/lib/projectSection.ts` exports `resolveProjectSection(searchParams): SidebarTabId` (valid ids from `sidebarItems`, default `articles`). `useShellLocation` (read by `AppShell`) and `ProjectProvider` (wraps `ProjectView` only) call it on every render, so they cannot disagree. Navigation stays a URL write by the sidebar, `G`+letter shortcuts and run-screen exits. `AppShell` keeps not importing `ProjectContext`; a test pins that.

**Spec:** `docs/superpowers/specs/2026-12-20-puraite-roadmap-design.md` §5.1 (and §2 non-goals, §5 "Rules every slice inherits"). The spec merges via PR #1105; this plan is written against it.

## Global Constraints

- **Worktree.** `$WT` = `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-routing` (branch `claude/roadmap-routing`). Every command uses `git -C "$WT"` or absolute `$WT/...` paths; never touch the main checkout. Never `git stash`.
- **English only** in code, comments, commits, docs and copy keys.
- **Tooling runs from the repo root** (`$WT`): `npx vitest run <files>`, `npm run typecheck`, `npx eslint <files>`, `npx knip --no-tag-hints`. Never `cd frontend && npm ...`. If `$WT/node_modules` is missing or a symlink, run `cd "$WT" && npm ci` first.
- **Copy** goes through `frontend/lib/copy` (`t(namespace, key)`). This slice adds no user-visible string; `scripts/fitness/check_copy_keys.py` baseline only shrinks.
- **Dead code.** `npx knip --no-tag-hints` AND `npx knip --production --no-tag-hints` stay at zero after every task that deletes or adds an export. An export used only by tests fails the production mode: do not export what no production file imports.
- **React Compiler** (`frontend/AGENTS.md`): `panicThreshold: 'all_errors'`. No `try/finally` in component or hook bodies; no `*Ref` props read off `props`; no template-literal computed keys. The derivation below is a plain const computed in render, which the compiler memoizes.
- **No API change.** No route or schema is touched, so `npm run generate:api-types` is not needed.
- **Commit per task** with a conventional-commit title; **never push**. End every commit message with the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Behaviour change from removing the mirror effect (verified in the tree)

`ProjectProvider` today (a) writes `?tab=<activeTab>` with `replace` in a mount/dep effect and (b) keeps `activeTab` in `useState` synced during render. Removing (a) changes exactly two observable things:

1. A bare `/projects/:id` is no longer rewritten to `?tab=articles`; an unknown `?tab=bogus` is no longer rewritten either (the old effect set `tab` to the fallback). Both render Articles. Spec §5.1: "bare `/projects/:id` → Articles with no URL rewrite".
2. The provider no longer issues a `replace` navigation on mount, which is what clobbered redirecting children (the hazard documented in the old comment).

Nothing relies on (1): `rg "searchParams.get\('tab'\)"` shows only `useShellLocation` and `ProjectContext` read `tab`; the sidebar, `G`+letter shortcuts (`useNavigationShortcuts.ts:42`) and run-screen exits (`useRunLifecycleScreen.ts:78`, `exitRoute = /projects/:id?tab=<section>`) all write an explicit `?tab=`; `ProjectView` writes `tab=articles` itself when opening the article editor. The Playwright assertions on `tab=` (`frontend/e2e/flows/extraction-navigation.ui.e2e.ts:37`, `qa-flow.ui.e2e.ts:293`) follow an explicit `exitRoute` navigation, not the mirror, and no e2e navigates to a bare project URL then asserts `tab=` (verify with the command in Task 2 step 7). `ProjectView`'s own effects (`activeTab !== 'articles'` cleanup of `articleEditor`/`articleId`/`articleView`, and the `mode === 'edit' && !id` cleanup) use functional `setSearchParams` and read `activeTab`, which keeps the same value; they are unchanged. `ExtractionInterface` keeps its own unrelated `extractionTab` URL mirror: out of scope, untouched.

## Acceptance map (spec §5.1 → test)

| Acceptance item | Test (file › name) |
|---|---|
| Valid ids come from `sidebarItems`; default `articles` | `frontend/lib/projectSection.test.ts` › `resolveProjectSection accepts every sidebar id`, `... falls back to articles` |
| Unknown `?tab=` → Articles | `projectSection.test.ts` › `rejects unknown, empty, cased and prototype keys`; `ProjectContext.tabs.test.tsx` › `falls back to articles for an unknown tab without rewriting the URL` |
| Bare `/projects/:id` → Articles, no URL rewrite | `ProjectContext.tabs.test.tsx` › `bare project route is Articles and the URL is not rewritten` |
| `ProjectContext.activeTab` derived; no setters | `ProjectContext.tabs.test.tsx` › `exposes no tab setter`, `follows a URL change without writing to it` |
| `useShellLocation` and `ProjectContext` agree | `frontend/test/hooks/useShellLocation.test.tsx` › `agrees with resolveProjectSection for every sidebar id` |
| `AppShell` never imports `ProjectContext` | `frontend/test/projectSectionNav.test.tsx` › `AppShell does not import ProjectContext` |
| Sidebar click | `projectSectionNav.test.tsx` › `a section click changes the section ProjectContext reports` |
| `G`+letter shortcut | `projectSectionNav.test.tsx` › `G then E reaches Extraction` |
| Cold deep link `?tab=protocol&section=eligibility` | `projectSectionNav.test.tsx` › `a cold deep link keeps tab and section` |
| Browser Back restores previous section | `projectSectionNav.test.tsx` › `Back restores the previous section` |
| `ProjectSettings` legacy redirect | `projectSectionNav.test.tsx` › `the ProjectSettings legacy redirect is not clobbered` |
| `screeningTab`/`status`/`articleId` reach their owners | `projectSectionNav.test.tsx` › `owner params survive the provider` |
| Redirecting child not clobbered | `projectSectionNav.test.tsx` › `a redirecting child is not clobbered` |
| Docs: roadmap + non-goals in `docs/ROADMAP.md` | Task 3 verify greps + `bash scripts/docs/check-frontmatter.sh` |

## Task order

| Task | Title | Depends on |
|---|---|---|
| 1 | Pure resolver; `useShellLocation` calls it | — |
| 2 | Derive `ProjectContext.activeTab`; delete the mirror and dead setters; acceptance tests | 1 |
| 3 | Docs: roadmap and deferred non-goals in `docs/ROADMAP.md` | — (commit after 2) |

---

### Task 1: Pure resolver; `useShellLocation` calls it

**Files:**
- Create: `$WT/frontend/lib/projectSection.ts`
- Create: `$WT/frontend/lib/projectSection.test.ts`
- Modify: `$WT/frontend/hooks/useShellLocation.ts`
- Modify: `$WT/frontend/test/hooks/useShellLocation.test.tsx`

- [ ] **Step 1: Write the failing resolver test.** Create `frontend/lib/projectSection.test.ts`:

```ts
import {describe, expect, it} from 'vitest';
import {sidebarItems} from '@/components/layout/sidebarConfig';
import {resolveProjectSection} from '@/lib/projectSection';

const params = (query: string) => new URLSearchParams(query);

describe('resolveProjectSection', () => {
  it.each(sidebarItems.map((item) => item.id))('accepts every sidebar id: %s', (id) => {
    expect(resolveProjectSection(params(`tab=${id}`))).toBe(id);
  });

  it('falls back to articles when there is no tab', () => {
    expect(resolveProjectSection(params(''))).toBe('articles');
    expect(resolveProjectSection(params('section=eligibility'))).toBe('articles');
  });

  it.each(['bogus', '', 'Protocol', 'constructor', '__proto__', 'toString'])(
    'rejects unknown, empty, cased and prototype keys: %j',
    (tab) => {
      expect(resolveProjectSection(params(`tab=${encodeURIComponent(tab)}`))).toBe('articles');
    },
  );

  it('reads only the first tab value and ignores other params', () => {
    expect(resolveProjectSection(params('tab=extraction&tab=quality&extractionTab=dashboard'))).toBe('extraction');
  });
});
```

- [ ] **Step 2: Run it red.** `cd "$WT" && npx vitest run frontend/lib/projectSection.test.ts` → FAIL (`Failed to resolve import "@/lib/projectSection"`).

- [ ] **Step 3: Implement the resolver.** Create `frontend/lib/projectSection.ts`. The default is deliberately not exported: only this module needs it in production, and a test-only export fails `knip --production`.

```ts
/**
 * The one rule that turns a project URL into a section.
 *
 * `useShellLocation` (the shell above the project route) and `ProjectProvider`
 * (the project view) both call this on every render, so the rail, the
 * breadcrumb and the content can never disagree: a section the rail links to
 * is a section the content accepts. Valid ids come from `sidebarItems`; adding
 * a rail entry makes it routable here with no second list to update.
 *
 * Pure and read-only: it never writes the URL. A bare `/projects/:id` and an
 * unknown `?tab=` both resolve to Articles and leave the address bar alone.
 */
import {sidebarItems, type SidebarTabId} from '@/components/layout/sidebarConfig';

const DEFAULT_SECTION: SidebarTabId = 'articles';

const SECTION_IDS: ReadonlySet<string> = new Set(sidebarItems.map((item) => item.id));

export function resolveProjectSection(searchParams: URLSearchParams): SidebarTabId {
  const tab = searchParams.get('tab');
  return tab !== null && SECTION_IDS.has(tab) ? (tab as SidebarTabId) : DEFAULT_SECTION;
}
```

- [ ] **Step 4: Run it green.** `npx vitest run frontend/lib/projectSection.test.ts` → all pass.

- [ ] **Step 5: Write the failing agreement test.** In `frontend/test/hooks/useShellLocation.test.tsx` replace the import line `import {DEFAULT_PROJECT_TAB, useShellLocation} from '@/hooks/useShellLocation';` with:

```tsx
import {useShellLocation} from '@/hooks/useShellLocation';
import {resolveProjectSection} from '@/lib/projectSection';
import {sidebarItems} from '@/components/layout/sidebarConfig';
```

Replace each `DEFAULT_PROJECT_TAB` with the literal `'articles'`, and append inside the `describe`:

```tsx
  it.each(sidebarItems.map((item) => item.id))('agrees with resolveProjectSection for every sidebar id: %s', (id) => {
    const query = `tab=${id}`;
    expect(at(`/projects/p1?${query}`).activeSection).toBe(resolveProjectSection(new URLSearchParams(query)));
  });
```

Run `npx vitest run frontend/test/hooks/useShellLocation.test.tsx` → still passes (the hook's private list is equivalent today), so this is the characterization the next step must keep green; the red evidence for this task is Step 2.

- [ ] **Step 6: Make `useShellLocation` call the resolver.** In `frontend/hooks/useShellLocation.ts`:
  - Replace the import `import {sidebarItems, type SidebarTabId} from '@/components/layout/sidebarConfig';` with `import type {SidebarTabId} from '@/components/layout/sidebarConfig';` and add `import {resolveProjectSection} from '@/lib/projectSection';`.
  - Delete the `DEFAULT_PROJECT_TAB` export (and its doc comment) and the `VALID_SECTIONS` const.
  - Replace the `const tab = ...; const activeSection = ...` block with `const activeSection = resolveProjectSection(searchParams);`.
  - Leave the header comment for Task 2 (it describes the mirror that Task 2 deletes).

- [ ] **Step 7: Verify.**
  - `npx vitest run frontend/lib/projectSection.test.ts frontend/test/hooks/useShellLocation.test.tsx frontend/test/appShell.routes.test.tsx` → all pass.
  - `npm run typecheck` → exit 0.
  - `npx eslint frontend/lib/projectSection.ts frontend/lib/projectSection.test.ts frontend/hooks/useShellLocation.ts frontend/test/hooks/useShellLocation.test.tsx` → no output.
  - `rg "DEFAULT_PROJECT_TAB|VALID_SECTIONS" frontend` → no matches.
  - `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` → both report nothing.

- [ ] **Step 8: Commit.**

```bash
git -C "$WT" add frontend/lib/projectSection.ts frontend/lib/projectSection.test.ts frontend/hooks/useShellLocation.ts frontend/test/hooks/useShellLocation.test.tsx
git -C "$WT" commit -m "refactor(routing): one pure project-section resolver

resolveProjectSection(searchParams) is the single rule for which project
section a URL names. useShellLocation calls it; its private section list
and DEFAULT_PROJECT_TAB export are deleted.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: Derive `ProjectContext.activeTab`; delete the mirror and dead setters; acceptance tests

**Files:**
- Modify: `$WT/frontend/contexts/ProjectContext.tsx`
- Modify: `$WT/frontend/test/contexts/ProjectContext.tabs.test.tsx`
- Modify: `$WT/frontend/test/projectSectionNav.test.tsx`
- Modify (comments only): `$WT/frontend/hooks/useShellLocation.ts`, `$WT/frontend/components/layout/AppShell.tsx`, `$WT/frontend/components/layout/ProjectSidebar.tsx`
- No change needed: `$WT/frontend/pages/ProjectView.tsx` (reads `project`, `setProject`, `activeTab` only; `activeTab` narrows from `string` to `SidebarTabId`, which its `switch` accepts).

- [ ] **Step 1: Write the failing context tests.** Replace `frontend/test/contexts/ProjectContext.tabs.test.tsx` with:

```tsx
/**
 * ProjectProvider reports the section the URL names and nothing else: no
 * state, no setter, no URL write. It once kept its own tab list (which lacked
 * `protocol`) and a mount effect that wrote `?tab=` back, so a bare project
 * URL was rewritten and redirecting children were clobbered.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {sidebarItems} from '@/components/layout/sidebarConfig';

function Probe() {
  const context = useProject();
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="tab">{context.activeTab}</span>
      <span data-testid="search">{location.search}</span>
      <span data-testid="keys">{Object.keys(context).sort().join(',')}</span>
      <button type="button" onClick={() => navigate('/projects/p1?tab=quality')}>go-quality</button>
    </>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ProjectProvider>
        <Probe />
      </ProjectProvider>
    </MemoryRouter>,
  );
}

describe('ProjectProvider tab routing', () => {
  it.each(sidebarItems.map((item) => item.id))('keeps ?tab=%s active', (id) => {
    renderAt(`/projects/p1?tab=${id}`);
    expect(screen.getByTestId('tab')).toHaveTextContent(id);
  });

  it('preserves the section param on a Protocol deep link', () => {
    renderAt('/projects/p1?tab=protocol&section=eligibility');
    expect(screen.getByTestId('tab')).toHaveTextContent('protocol');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=protocol&section=eligibility');
  });

  it('bare project route is Articles and the URL is not rewritten', () => {
    renderAt('/projects/p1');
    expect(screen.getByTestId('tab')).toHaveTextContent('articles');
    expect(screen.getByTestId('search')).toHaveTextContent(/^$/);
  });

  it('falls back to articles for an unknown tab without rewriting the URL', () => {
    renderAt('/projects/p1?tab=bogus');
    expect(screen.getByTestId('tab')).toHaveTextContent('articles');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=bogus');
  });

  it('exposes no tab setter', () => {
    renderAt('/projects/p1?tab=articles');
    expect(screen.getByTestId('keys')).toHaveTextContent('activeTab,project,setProject');
  });

  it('follows a URL change without writing to it', async () => {
    renderAt('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'go-quality'}));
    expect(screen.getByTestId('tab')).toHaveTextContent('quality');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=quality');
  });
});
```

- [ ] **Step 2: Run it red.** `cd "$WT" && npx vitest run frontend/test/contexts/ProjectContext.tabs.test.tsx` → FAIL on `bare project route...` (search is `?tab=articles`), `falls back... unknown tab...` (search is `?tab=articles`) and `exposes no tab setter` (keys include `changeTab,setActiveTab`).

- [ ] **Step 3: Rewrite `frontend/contexts/ProjectContext.tsx`.** Replace the whole file with:

```tsx
/**
 * Context for the open project.
 *
 * `activeTab` is derived from the URL on every render through the same
 * resolver the shell uses; it is not state and this provider never writes the
 * URL. Navigation is a URL write by the sidebar, the `G`+letter shortcuts and
 * run-screen exits, and the provider simply follows. Because it writes
 * nothing, it can wrap a child that redirects on mount without clobbering the
 * redirect. AppShell still must not consume this context (it renders above the
 * provider, which wraps ProjectView alone).
 */

import React, {createContext, ReactNode, useContext, useState} from 'react';
import {useSearchParams} from 'react-router';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {SidebarTabId} from '@/components/layout/sidebarConfig';
import type {ProjectSummary} from '@/types/project';

export interface ProjectContextType {
  project: ProjectSummary | null;
  setProject: (project: ProjectSummary | null) => void;
  activeTab: SidebarTabId;
}

export const ProjectContext = createContext<ProjectContextType | undefined>(undefined);

interface ProjectProviderProps {
  children: ReactNode;
}

export const ProjectProvider: React.FC<ProjectProviderProps> = ({children}) => {
  const [searchParams] = useSearchParams();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const activeTab = resolveProjectSection(searchParams);

  return (
    <ProjectContext.Provider value={{project, setProject, activeTab}}>
      {children}
    </ProjectContext.Provider>
  );
};

export const useProject = () => {
  const context = useContext(ProjectContext);
  if (context === undefined) {
    throw new Error(t('common', 'errors_useProject'));
  }
  return context;
};
```

`VALID_TABS`, `setActiveTab`, `changeTab`, the render-time sync and the mirror `useEffect` are gone; `useEffect` and `sidebarItems` are no longer imported.

- [ ] **Step 4: Run green.** `npx vitest run frontend/test/contexts/ProjectContext.tabs.test.tsx` → all pass.

- [ ] **Step 5: Write the failing acceptance tests.** Replace `frontend/test/projectSectionNav.test.tsx` with the following. The harness mirrors `AppShell`: the sidebar and shortcut hook live in a sibling of `ProjectProvider`, not under it.

```tsx
/**
 * The URL is the only writer; the shell and ProjectContext both read it
 * through resolveProjectSection (spec 2026-12-20 §5.1).
 *
 * The harness mirrors AppShell minus chrome: the sidebar and the G+letter
 * shortcuts sit ABOVE ProjectProvider, exactly as in the app, so these tests
 * also pin that the provider writes nothing that could clobber a section the
 * rail just pushed or a redirect a child just made.
 */
import {useEffect, type ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams} from 'react-router';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {ProjectSidebar} from '@/components/layout/ProjectSidebar';
import {ProjectSettings} from '@/components/project/ProjectSettings';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';
import appShellSource from '@/components/layout/AppShell.tsx?raw';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));
vi.mock('@/components/layout/SidebarHeader', () => ({SidebarHeader: () => null}));
vi.mock('@/hooks/useProjectSettings', () => ({
  useProjectSettings: () => ({
    project: {id: 'p1', name: 'P'},
    loading: false,
    hasUnsavedChanges: false,
    updateProject: vi.fn(),
    saveProject: vi.fn(),
    loadProject: vi.fn(),
    staleFields: [],
    loadLatest: vi.fn(),
    keepMine: vi.fn(),
  }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({isManager: true})}));

function SectionProbe() {
  const {activeTab} = useProject();
  const location = useLocation();
  return (
    <>
      <output data-testid="section">{activeTab}</output>
      <output data-testid="search">{location.search}</output>
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>back</button>;
}

/** Stands in for any page that redirects on mount (see ProjectSettings). */
function RedirectChild() {
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', 'extraction');
        return next;
      },
      {replace: true},
    );
  }, [setSearchParams]);
  return null;
}

function OwnerProbe() {
  const [params] = useSearchParams();
  return (
    <output data-testid="owners">
      {['screeningTab', 'status', 'articleId'].map((key) => `${key}=${params.get(key)}`).join('|')}
    </output>
  );
}

function ShellLike({children}: {children?: ReactNode}) {
  const {projectId, activeSection} = useShellLocation();
  useNavigationShortcuts({projectId, onToggleSidebar: () => {}, onOpenProjectSwitcher: () => {}});
  return (
    <>
      <ProjectSidebar projectId={projectId} activeTab={activeSection ?? ''} />
      <BackButton />
      <ProjectProvider>
        <SectionProbe />
        {children}
      </ProjectProvider>
    </>
  );
}

function renderProjectRoute(initial: string, children?: ReactNode) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[initial]}>
        <SidebarProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ShellLike>{children}</ShellLike>} />
          </Routes>
        </SidebarProvider>
      </MemoryRouter>
    </TooltipProvider>,
  );
}

const section = () => screen.getByTestId('section');
const search = () => new URLSearchParams(screen.getByTestId('search').textContent ?? '');

describe('project section navigation', () => {
  it('starts on the section the URL names', () => {
    renderProjectRoute('/projects/p1?tab=articles');
    // Precondition for the tests below: the probe is live and reads 'articles',
    // so a later 'extraction' cannot be a coincidence of an empty render.
    expect(section()).toHaveTextContent('articles');
  });

  it('a section click changes the section ProjectContext reports', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
  });

  it('G then E reaches Extraction', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.keyboard('ge');
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    expect(search().get('tab')).toBe('extraction');
  });

  it('a cold deep link keeps tab and section', () => {
    renderProjectRoute('/projects/p1?tab=protocol&section=eligibility');
    expect(section()).toHaveTextContent('protocol');
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
  });

  it('Back restores the previous section', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    await userEvent.click(screen.getByRole('button', {name: 'back'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('articles');
    expect(search().get('tab')).toBe('articles');
  });

  it('owner params survive the provider', () => {
    renderProjectRoute(
      '/projects/p1?tab=screening&screeningTab=full_text&status=to_screen&articleId=a1',
      <OwnerProbe />,
    );
    expect(section()).toHaveTextContent('screening');
    expect(screen.getByTestId('owners')).toHaveTextContent(
      'screeningTab=full_text|status=to_screen|articleId=a1',
    );
  });

  it('a redirecting child is not clobbered', () => {
    renderProjectRoute('/projects/p1?tab=articles', <RedirectChild />);
    expect(search().get('tab')).toBe('extraction');
    expect(section()).toHaveTextContent('extraction');
  });

  it('the ProjectSettings legacy redirect is not clobbered', () => {
    renderProjectRoute(
      '/projects/p1?tab=settings&section=review-question',
      <ProjectSettings projectId="p1" />,
    );
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
    expect(section()).toHaveTextContent('protocol');
  });

  it('AppShell does not import ProjectContext', () => {
    expect(appShellSource).toMatch(/from\s+['"]@\/hooks\/useShellLocation['"]/);
    expect(appShellSource).not.toMatch(/from\s+['"][^'"]*ProjectContext['"]/);
  });
});
```

- [ ] **Step 6: Run the acceptance tests.** `npx vitest run frontend/test/projectSectionNav.test.tsx` -> all pass (Step 3 already applied). To prove the two redirect tests bite, reverse the provider change temporarily (never `git stash`): `git -C "$WT" diff -- frontend/contexts/ProjectContext.tsx > "$TMPDIR/ctx.patch" && git -C "$WT" apply -R "$TMPDIR/ctx.patch"`, run `npx vitest run frontend/test/projectSectionNav.test.tsx -t "redirect"` (expected FAIL: the old mirror rewrites `tab`), then `git -C "$WT" apply "$TMPDIR/ctx.patch"` and confirm `git -C "$WT" diff --stat` lists `ProjectContext.tsx` again. If the old provider does not fail them, keep the tests (they still pin the contract) and say so in the commit body.

- [ ] **Step 7: Verify.**
  - `npx vitest run frontend/lib/projectSection.test.ts frontend/test/hooks/useShellLocation.test.tsx frontend/test/appShell.routes.test.tsx` → all pass.
  - `npm run typecheck` → exit 0.
  - `npx eslint frontend/lib/projectSection.ts frontend/lib/projectSection.test.ts frontend/hooks/useShellLocation.ts frontend/test/hooks/useShellLocation.test.tsx` → no output.
  - `rg "DEFAULT_PROJECT_TAB|VALID_SECTIONS" frontend` → no matches.
  - `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` → both report nothing.

- [ ] **Step 8: Commit.**

```bash
git -C "$WT" add frontend/lib/projectSection.ts frontend/lib/projectSection.test.ts frontend/hooks/useShellLocation.ts frontend/test/hooks/useShellLocation.test.tsx
git -C "$WT" commit -m "refactor(routing): one pure project-section resolver

resolveProjectSection(searchParams) is the single rule for which project
section a URL names. useShellLocation calls it; its private section list
and DEFAULT_PROJECT_TAB export are deleted.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: Derive `ProjectContext.activeTab`; delete the mirror and dead setters; acceptance tests

**Files:**
- Modify: `$WT/frontend/contexts/ProjectContext.tsx`
- Modify: `$WT/frontend/test/contexts/ProjectContext.tabs.test.tsx`
- Modify: `$WT/frontend/test/projectSectionNav.test.tsx`
- Modify (comments only): `$WT/frontend/hooks/useShellLocation.ts`, `$WT/frontend/components/layout/AppShell.tsx`, `$WT/frontend/components/layout/ProjectSidebar.tsx`
- No change needed: `$WT/frontend/pages/ProjectView.tsx` (reads `project`, `setProject`, `activeTab` only; `activeTab` narrows from `string` to `SidebarTabId`, which its `switch` accepts).

- [ ] **Step 1: Write the failing context tests.** Replace `frontend/test/contexts/ProjectContext.tabs.test.tsx` with:

```tsx
/**
 * ProjectProvider reports the section the URL names and nothing else: no
 * state, no setter, no URL write. It once kept its own tab list (which lacked
 * `protocol`) and a mount effect that wrote `?tab=` back, so a bare project
 * URL was rewritten and redirecting children were clobbered.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {sidebarItems} from '@/components/layout/sidebarConfig';

function Probe() {
  const context = useProject();
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="tab">{context.activeTab}</span>
      <span data-testid="search">{location.search}</span>
      <span data-testid="keys">{Object.keys(context).sort().join(',')}</span>
      <button type="button" onClick={() => navigate('/projects/p1?tab=quality')}>go-quality</button>
    </>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ProjectProvider>
        <Probe />
      </ProjectProvider>
    </MemoryRouter>,
  );
}

describe('ProjectProvider tab routing', () => {
  it.each(sidebarItems.map((item) => item.id))('keeps ?tab=%s active', (id) => {
    renderAt(`/projects/p1?tab=${id}`);
    expect(screen.getByTestId('tab')).toHaveTextContent(id);
  });

  it('preserves the section param on a Protocol deep link', () => {
    renderAt('/projects/p1?tab=protocol&section=eligibility');
    expect(screen.getByTestId('tab')).toHaveTextContent('protocol');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=protocol&section=eligibility');
  });

  it('bare project route is Articles and the URL is not rewritten', () => {
    renderAt('/projects/p1');
    expect(screen.getByTestId('tab')).toHaveTextContent('articles');
    expect(screen.getByTestId('search')).toHaveTextContent(/^$/);
  });

  it('falls back to articles for an unknown tab without rewriting the URL', () => {
    renderAt('/projects/p1?tab=bogus');
    expect(screen.getByTestId('tab')).toHaveTextContent('articles');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=bogus');
  });

  it('exposes no tab setter', () => {
    renderAt('/projects/p1?tab=articles');
    expect(screen.getByTestId('keys')).toHaveTextContent('activeTab,project,setProject');
  });

  it('follows a URL change without writing to it', async () => {
    renderAt('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'go-quality'}));
    expect(screen.getByTestId('tab')).toHaveTextContent('quality');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=quality');
  });
});
```

- [ ] **Step 2: Run it red.** `cd "$WT" && npx vitest run frontend/test/contexts/ProjectContext.tabs.test.tsx` → FAIL on `bare project route...` (search is `?tab=articles`), `falls back... unknown tab...` (search is `?tab=articles`) and `exposes no tab setter` (keys include `changeTab,setActiveTab`).

- [ ] **Step 3: Rewrite `frontend/contexts/ProjectContext.tsx`.** Replace the whole file with:

```tsx
/**
 * Context for the open project.
 *
 * `activeTab` is derived from the URL on every render through the same
 * resolver the shell uses; it is not state and this provider never writes the
 * URL. Navigation is a URL write by the sidebar, the `G`+letter shortcuts and
 * run-screen exits, and the provider simply follows. Because it writes
 * nothing, it can wrap a child that redirects on mount without clobbering the
 * redirect. AppShell still must not consume this context (it renders above the
 * provider, which wraps ProjectView alone).
 */

import React, {createContext, ReactNode, useContext, useState} from 'react';
import {useSearchParams} from 'react-router';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {SidebarTabId} from '@/components/layout/sidebarConfig';
import type {ProjectSummary} from '@/types/project';

export interface ProjectContextType {
  project: ProjectSummary | null;
  setProject: (project: ProjectSummary | null) => void;
  activeTab: SidebarTabId;
}

export const ProjectContext = createContext<ProjectContextType | undefined>(undefined);

interface ProjectProviderProps {
  children: ReactNode;
}

export const ProjectProvider: React.FC<ProjectProviderProps> = ({children}) => {
  const [searchParams] = useSearchParams();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const activeTab = resolveProjectSection(searchParams);

  return (
    <ProjectContext.Provider value={{project, setProject, activeTab}}>
      {children}
    </ProjectContext.Provider>
  );
};

export const useProject = () => {
  const context = useContext(ProjectContext);
  if (context === undefined) {
    throw new Error(t('common', 'errors_useProject'));
  }
  return context;
};
```

`VALID_TABS`, `setActiveTab`, `changeTab`, the render-time sync and the mirror `useEffect` are gone; `useEffect` and `sidebarItems` are no longer imported.

- [ ] **Step 4: Run green.** `npx vitest run frontend/test/contexts/ProjectContext.tabs.test.tsx` → all pass.

- [ ] **Step 5: Write the failing acceptance tests.** Replace `frontend/test/projectSectionNav.test.tsx` with the following. The harness mirrors `AppShell`: the sidebar and shortcut hook live in a sibling of `ProjectProvider`, not under it.

```tsx
/**
 * The URL is the only writer; the shell and ProjectContext both read it
 * through resolveProjectSection (spec 2026-12-20 §5.1).
 *
 * The harness mirrors AppShell minus chrome: the sidebar and the G+letter
 * shortcuts sit ABOVE ProjectProvider, exactly as in the app, so these tests
 * also pin that the provider writes nothing that could clobber a section the
 * rail just pushed or a redirect a child just made.
 */
import {useEffect, type ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams} from 'react-router';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {TooltipProvider} from '@/components/ui/tooltip';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {ProjectSidebar} from '@/components/layout/ProjectSidebar';
import {ProjectSettings} from '@/components/project/ProjectSettings';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';
import appShellSource from '@/components/layout/AppShell.tsx?raw';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));
vi.mock('@/components/layout/SidebarHeader', () => ({SidebarHeader: () => null}));
vi.mock('@/hooks/useProjectSettings', () => ({
  useProjectSettings: () => ({
    project: {id: 'p1', name: 'P'},
    loading: false,
    hasUnsavedChanges: false,
    updateProject: vi.fn(),
    saveProject: vi.fn(),
    loadProject: vi.fn(),
    staleFields: [],
    loadLatest: vi.fn(),
    keepMine: vi.fn(),
  }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({isManager: true})}));

function SectionProbe() {
  const {activeTab} = useProject();
  const location = useLocation();
  return (
    <>
      <output data-testid="section">{activeTab}</output>
      <output data-testid="search">{location.search}</output>
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>back</button>;
}

/** Stands in for any page that redirects on mount (see ProjectSettings). */
function RedirectChild() {
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', 'extraction');
        return next;
      },
      {replace: true},
    );
  }, [setSearchParams]);
  return null;
}

function OwnerProbe() {
  const [params] = useSearchParams();
  return (
    <output data-testid="owners">
      {['screeningTab', 'status', 'articleId'].map((key) => `${key}=${params.get(key)}`).join('|')}
    </output>
  );
}

function ShellLike({children}: {children?: ReactNode}) {
  const {projectId, activeSection} = useShellLocation();
  useNavigationShortcuts({projectId, onToggleSidebar: () => {}, onOpenProjectSwitcher: () => {}});
  return (
    <>
      <ProjectSidebar projectId={projectId} activeTab={activeSection ?? ''} />
      <BackButton />
      <ProjectProvider>
        <SectionProbe />
        {children}
      </ProjectProvider>
    </>
  );
}

function renderProjectRoute(initial: string, children?: ReactNode) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[initial]}>
        <SidebarProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ShellLike>{children}</ShellLike>} />
          </Routes>
        </SidebarProvider>
      </MemoryRouter>
    </TooltipProvider>,
  );
}

const section = () => screen.getByTestId('section');
const search = () => new URLSearchParams(screen.getByTestId('search').textContent ?? '');

describe('project section navigation', () => {
  it('starts on the section the URL names', () => {
    renderProjectRoute('/projects/p1?tab=articles');
    // Precondition for the tests below: the probe is live and reads 'articles',
    // so a later 'extraction' cannot be a coincidence of an empty render.
    expect(section()).toHaveTextContent('articles');
  });

  it('a section click changes the section ProjectContext reports', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
  });

  it('G then E reaches Extraction', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.keyboard('ge');
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    expect(search().get('tab')).toBe('extraction');
  });

  it('a cold deep link keeps tab and section', () => {
    renderProjectRoute('/projects/p1?tab=protocol&section=eligibility');
    expect(section()).toHaveTextContent('protocol');
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
  });

  it('Back restores the previous section', async () => {
    renderProjectRoute('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'navDataExtraction'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('extraction');
    await userEvent.click(screen.getByRole('button', {name: 'back'}));
    expect(await screen.findByTestId('section')).toHaveTextContent('articles');
    expect(search().get('tab')).toBe('articles');
  });

  it('owner params survive the provider', () => {
    renderProjectRoute(
      '/projects/p1?tab=screening&screeningTab=full_text&status=to_screen&articleId=a1',
      <OwnerProbe />,
    );
    expect(section()).toHaveTextContent('screening');
    expect(screen.getByTestId('owners')).toHaveTextContent(
      'screeningTab=full_text|status=to_screen|articleId=a1',
    );
  });

  it('a redirecting child is not clobbered', () => {
    renderProjectRoute('/projects/p1?tab=articles', <RedirectChild />);
    expect(search().get('tab')).toBe('extraction');
    expect(section()).toHaveTextContent('extraction');
  });

  it('the ProjectSettings legacy redirect is not clobbered', () => {
    renderProjectRoute(
      '/projects/p1?tab=settings&section=review-question',
      <ProjectSettings projectId="p1" />,
    );
    expect(search().get('tab')).toBe('protocol');
    expect(search().get('section')).toBe('eligibility');
    expect(section()).toHaveTextContent('protocol');
  });

  it('AppShell does not import ProjectContext', () => {
    expect(appShellSource).toMatch(/from\s+['"]@\/hooks\/useShellLocation['"]/);
    expect(appShellSource).not.toMatch(/from\s+['"][^'"]*ProjectContext['"]/);
  });
});
```

- [ ] **Step 6: Run the acceptance tests.** `npx vitest run frontend/test/projectSectionNav.test.tsx`. Record the result honestly: with Steps 3–4 already applied, all tests pass. To prove the two hazard tests bite, temporarily run them against the old provider: `git -C "$WT" stash` is forbidden, so instead `git -C "$WT" show HEAD:frontend/contexts/ProjectContext.tsx > /tmp/ProjectContext.old.tsx` is NOT needed; use `git -C "$WT" diff HEAD -- frontend/contexts/ProjectContext.tsx > "$TMPDIR/ctx.patch" && git -C "$WT" apply -R "$TMPDIR/ctx.patch"`, run `npx vitest run frontend/test/projectSectionNav.test.tsx -t "redirect"` (expected FAIL: `a redirecting child is not clobbered` and `the ProjectSettings legacy redirect is not clobbered` see the old mirror's `tab=articles`/`tab=settings`), then `git -C "$WT" apply "$TMPDIR/ctx.patch"` to restore. Confirm `git -C "$WT" diff --stat` lists `ProjectContext.tsx` again before continuing. If the old provider does not fail them, keep the tests (they still pin the contract) and say so in the commit body.

- [ ] **Step 7: Stale comments and the e2e check.**
  - `frontend/hooks/useShellLocation.ts` header: replace the paragraph that says ProjectProvider writes `?tab=` in a mount effect with: "AppShell must NOT consume ProjectContext: the provider wraps ProjectView alone and everything above it — shell, sidebar, breadcrumb, section-view switcher — reads the URL through `resolveProjectSection`, the same rule the provider uses. `frontend/test/projectSectionNav.test.tsx` pins that AppShell never imports it." Keep the spec reference line.
  - `frontend/components/layout/AppShell.tsx` header: change "ProjectProvider writes `?tab=` in a mount effect and stays wrapping ProjectView alone (spec §3.1)" to "ProjectProvider stays wrapping ProjectView alone (spec §3.1)".
  - `frontend/components/layout/ProjectSidebar.tsx` header: change "ProjectContext already syncs `activeTab` FROM the URL during render, so it follows without change" to "ProjectContext derives `activeTab` from the same URL through `resolveProjectSection`, so it follows without change".
  - Confirm no e2e navigates to a bare project URL and asserts `tab=`: `rg -n "projects/\\$\\{[A-Za-z.]+\\}[\`\"']" frontend/e2e` → no match (if one appears, change its assertion to the rendered section, not the URL). Confirm the two `tab=` assertions follow `exitRoute`: `rg -n "exitRoute" frontend/hooks/runs/useRunLifecycleScreen.ts` → lines 78, 88, 90.

- [ ] **Step 8: Verify.**
  - `npx vitest run frontend/test/projectSectionNav.test.tsx frontend/test/contexts/ProjectContext.tabs.test.tsx frontend/test/hooks/useShellLocation.test.tsx frontend/test/appShell.routes.test.tsx frontend/test/pages frontend/test/components/ProjectSettings.sections.test.tsx frontend/components/layout frontend/components/navigation` → all pass (the `pages` folder holds the `ProjectView.*` tests that wrap `ProjectProvider`).
  - `npm run typecheck` → exit 0.
  - `npx eslint frontend/contexts/ProjectContext.tsx frontend/test/projectSectionNav.test.tsx frontend/test/contexts/ProjectContext.tabs.test.tsx frontend/hooks/useShellLocation.ts frontend/components/layout/AppShell.tsx frontend/components/layout/ProjectSidebar.tsx` → no output.
  - `rg -n "VALID_TABS|VALID_SECTIONS|setActiveTab|changeTab" frontend/contexts frontend/hooks/useShellLocation.ts frontend/pages/ProjectView.tsx` → no matches (`ExtractionInterface`, `UserSettings` and `PubMedImportDialog` keep their own unrelated local names).
  - `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` → both report nothing.
  - `npm run test:run` → whole frontend suite green (catches any other test that mocked `useProject` with `setActiveTab`; `rg -n "setActiveTab|changeTab" frontend/test` should show none for ProjectContext).

- [ ] **Step 9: Commit.**

```bash
git -C "$WT" add frontend/contexts/ProjectContext.tsx frontend/test/contexts/ProjectContext.tabs.test.tsx frontend/test/projectSectionNav.test.tsx frontend/hooks/useShellLocation.ts frontend/components/layout/AppShell.tsx frontend/components/layout/ProjectSidebar.tsx
git -C "$WT" commit -m "refactor(routing): derive ProjectContext.activeTab from the URL

activeTab is resolveProjectSection(searchParams): no state, no render-time
sync, no URL-writing effect. VALID_TABS, setActiveTab and changeTab (no
callers) are deleted. A bare project URL is no longer rewritten and a
redirecting child is no longer clobbered. Navigation tests cover sidebar,
G+letter, deep link, Back, the ProjectSettings legacy redirect, owner params
and the AppShell import boundary.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 3: Docs — roadmap and deferred non-goals in `docs/ROADMAP.md`

**Files:**
- Modify: `$WT/docs/ROADMAP.md`
- Create (this plan, already committed by the plan-writer): `$WT/docs/superpowers/plans/2026-12-20-puraite-roadmap-routing.md`

Note: the spec file arrives with PR #1105. The relative link below resolves only once that PR is on the base branch; the repo has no markdown link checker (`scripts/docs/` holds only `check-frontmatter.sh` and `check-staleness.sh`), so this cannot fail CI.

- [ ] **Step 1: Write the failing check.** From `$WT`, run (every line must print `ok`; today they all print `MISSING`):

```bash
cd "$WT" && for pat in \
  'puraite-roadmap-design.md' \
  'Open Access retrieval' \
  'query builder' \
  'RoB 2' \
  'GRADE' \
  'NCT/DRKS' \
  'PRISMA-trAIce' \
  'fuzzy deduplication' \
  'last_reviewed: 2026-12-20' \
  'Last reviewed: 2026-12-20'; do
  grep -q -- "$pat" docs/ROADMAP.md && echo "ok      $pat" || echo "MISSING $pat"
done
```

Expected before the edit: ten `MISSING` lines. Before writing, also run `grep -n -i "open access\|query builder\|RoB 2\|GRADE\|trial-registry\|trAIce\|fuzzy" docs/ROADMAP.md` to confirm none of the deferred items is already listed (so you add only the missing ones; if a bullet already exists, do not duplicate it, and adjust the check list).

- [ ] **Step 2: Edit `docs/ROADMAP.md`.**
  - Frontmatter `last_reviewed: 2026-10-23` → `last_reviewed: 2026-12-20`; the `> **Status:** Stable · Last reviewed: 2026-10-23 · Owner: @raphaelfh` line → `2026-12-20`.
  - In `## Future cycles — designed, not started`, add a bullet after the screening bullet:

```markdown
- [ ] **Review continuity roadmap** — walk a review from protocol to
  reporting without losing the thread: one project-section resolver,
  empty/loading/error states and one import menu, one explicit article scope
  (Included reports, All articles, Externally selected) shared by Extraction,
  Quality Assessment, AI batches and export, missing-PDF handling, a
  role-aware Overview, AI pre-screen, related publications grouped into
  studies, reporting outputs and an analysis-ready export. Eleven slices, each
  its own PR, ordered in the spec's §6. Approved 2026-12-20 in
  [`docs/superpowers/specs/2026-12-20-puraite-roadmap-design.md`](superpowers/specs/2026-12-20-puraite-roadmap-design.md);
  slice `routing` is planned in
  [`docs/superpowers/plans/2026-12-20-puraite-roadmap-routing.md`](superpowers/plans/2026-12-20-puraite-roadmap-routing.md).
```

  - Add a new section after `## Future cycles — designed, not started` (before `## Recently shipped`):

```markdown
## Deferred non-goals of the review-continuity roadmap

Recorded so they are not mistaken for omissions (spec §2). None is scheduled.

- [ ] **Open Access retrieval** — fetching full texts automatically; needs a source policy first.
- [ ] **Direct database search and query builder** — searches stay outside prumo; imports stay PubMed IDs, RIS and Zotero.
- [ ] **Protocol document import and revision diff.**
- [ ] **Further risk-of-bias instruments** — RoB 2, ROBINS-I, NOS and JBI.
- [ ] **GRADE certainty assessment.**
- [ ] **Embedded R or any in-app estimate** — the analysis slice maps roles, previews and exports only.
- [ ] **Trial-registry (NCT/DRKS) auto-linking.**
- [ ] **Quick-evidence and standalone statistics entry modes.**
- [ ] **PRISMA-trAIce toggle and DOCX/PPTX export.**
- [ ] **MCP tools for screening and deduplication.**
- [ ] **Fuzzy deduplication.**
```

- [ ] **Step 3: Re-run the Step 1 loop.** Expected: ten `ok` lines.

- [ ] **Step 4: Verify docs gates.** `git -C "$WT" add docs/ROADMAP.md && cd "$WT" && bash scripts/docs/check-frontmatter.sh` → exit 0 with no `MISSING`/`INVALID` lines; `bash scripts/docs/check-staleness.sh` → exit 0 (or the script's normal output; it must not newly flag `docs/ROADMAP.md`).

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" commit -m "docs(roadmap): add the review-continuity roadmap and its deferred non-goals

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

## Self-review checklist (run before handing the slice back)

- [ ] Every row of the acceptance map names a test that exists and passes.
- [ ] `rg -n "VALID_TABS|VALID_SECTIONS|DEFAULT_PROJECT_TAB" frontend` → no matches; `setActiveTab`/`changeTab` survive only in `ExtractionInterface`, `UserSettings`, `PubMedImportDialog` (unrelated local names).
- [ ] `git -C "$WT" log --oneline -3` shows three conventional commits, none pushed.
