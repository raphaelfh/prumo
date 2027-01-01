---
status: shipped
last_reviewed: 2026-12-27
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Report, cite, contribute: implementation plan

> **Archived: historical record, not the current state.** Shipped in #1204.

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** from the user menu, a person can report a problem without a GitHub account, cite prumo in one click and find the repository.

**Architecture:** one module holds the citation and the GitHub addresses; Settings gains an About section that uses it; the menu's help placeholder becomes three working items. A test ties the module to `CITATION.cff`.

**Tech stack:** React, Vitest, Markdown, CFF 1.2.0.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-27-github-and-citation-design.md`.

## Global constraints

- Worktree: `.claude/worktrees/github-help`, branch `feat/github-help`. Never edit the main checkout. No push.
- No backend, database, API or dependency change. All UI copy in `frontend/lib/copy/`, in English, plain and short.
- R2: no version and no DOI. R3: links only, nothing loads from GitHub. R4: `target="_blank"`, `rel="noopener noreferrer"`, no id in the address.
- One sentence about a star, in About only. No banner, badge or count.
- Reuse `FeedbackDialog`, `CopyBlock`, `ToggleGroup`, `SettingsPage`, `SettingsGroup`, `SettingsRow`. No new pattern component.
- Author: given names `Raphael Federicci`, family name `Haddad`; Vancouver form `Haddad RF`. Year `2025` (the repository was created on 2025-12-15). The owner confirmed both on 2026-12-27.
- Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`. No model name.

## Review focus

- The form opened from the menu must survive the menu closing: its state lives outside `DropdownMenuContent`, and focus must not be lost.
- The form opened as a suggestion, closed, then opened as a report: it starts on "bug".
- The access date is the person's local day, not the UTC day.
- `?tab=about` typed by hand, and a click in the menu while already on `/settings`: both show About.
- At 360 px wide nothing overflows: the BibTeX text and the four contribute rows.

### Task 1: menu, About section, citation and repository files

**Files:**
- Create: `CITATION.cff`, `frontend/lib/citation.ts`, `frontend/components/user/AboutSection.tsx`, `frontend/lib/copy/about.ts` (registered in `frontend/lib/copy/index.ts`)
- Modify: `frontend/components/layout/UserMenu.tsx`, `frontend/lib/copy/layout.ts` (remove `helpAndSupport`), `frontend/components/feedback/FeedbackDialog.tsx`, `frontend/pages/UserSettings.tsx`, `frontend/lib/copy/user.ts`
- Modify: `.github/CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/{bug_report,feature_request,question}.md`, `README.md`
- Test: `frontend/lib/citation.test.ts`, `frontend/components/user/AboutSection.test.tsx`, `UserMenu.test.tsx`, `frontend/test/UserSettings.test.tsx`, `frontend/test/feedback-dialog.test.tsx`

**Interfaces:**
- `frontend/lib/citation.ts`: `REPO_URL = 'https://github.com/raphaelfh/prumo'`; `CONTRIBUTING_URL` = `REPO_URL` + `/blob/main/.github/CONTRIBUTING.md`; `DISCUSSIONS_URL` = `REPO_URL` + `/discussions`; `SOFTWARE = {title: 'prumo', familyName, givenNames, year, license: 'AGPL-3.0-only', url}`; `type CitationFormat = 'vancouver' | 'bibtex' | 'ris'`; `citation(format: CitationFormat, accessed: Date): string`.
- `FeedbackDialog` gains `initialType?: FeedbackType`, default `'bug'`; its reset returns to `initialType`.

- [ ] **Step 1: failing tests.**
  - `citation('vancouver', new Date(2026, 11, 7))` is `Haddad RF. prumo [software]. 2025 [cited 2026 Dec 7]. Available from: https://github.com/raphaelfh/prumo`. Month names are fixed English abbreviations, never the browser's language.
  - BibTeX is a `@software{prumo, ...}` entry with `author = {Haddad, Raphael Federicci}`, `title = {{prumo}}`, `year`, `url`, `urldate = {2026-12-07}`. RIS starts `TY  - COMP`, has `AU`, `TI`, `PY`, `UR`, `Y2  - 2026/12/07/`, and ends `ER  -` followed by a space.
  - `CITATION.cff` read from disk with plain line matches equals `SOFTWARE` (title, both names, licence, repository URL); it holds no `version` and no `doi` line. Do not add a YAML dependency.
  - Menu: the three items; the first opens the form on "bug"; the second goes to `/settings?tab=about`; the third is a link that meets R4; "Help & support" is gone.
  - About: each format shows and copies its text; "Suggest an extraction template" opens the form on "suggestion"; every external link meets R4 and its accessible name says it opens in a new tab.
  - Settings: four tabs, and `?tab=about` opens the fourth.
- [ ] **Step 2: run them, see them fail** for the right reason.
- [ ] **Step 3: implement.** Copy as in the spec, section 2, exactly. The star sentence is plain text with one link on "a star on GitHub".
- [ ] **Step 4: repository files.** `CITATION.cff` (cff-version 1.2.0, message, type software, title, authors, license, repository-code, url). `CONTRIBUTING.md`: first section "You do not need to code to help" (report, suggest an extraction template, fix wording, cite), Node 24. Issue templates: the spec's sentence at the top, after the frontmatter. README: "How to cite" before "Contributing", with the Vancouver text without an access date, and a pointer to GitHub's "Cite this repository" and the app's About section.
- [ ] **Step 5: gates.** The new and changed tests, then the full frontend suite, typecheck, lint, knip and the copy checks as `package.json` defines them; markdownlint and cspell as `docs-ci.yml` runs them, on the changed Markdown.
- [ ] **Step 6: commit** `feat(shell): report, cite and contribute from the user menu`.

## After the build (orchestrator)

Visual check of the menu and the section at 360 px and 1280 px, light and dark. `CITATION.cff` against the CFF 1.2.0 schema once, by hand.
