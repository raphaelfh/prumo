---
status: shipped
last_reviewed: 2026-12-27
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Report, cite, contribute: a quiet way from the app to GitHub

> **Archived: historical record, not the current state.** Shipped in #1204.

## 1. Why

prumo is open source, but nothing in the app says so, and nothing says how to cite it. "Help & support" in the user menu
only shows "coming soon". Researchers who want to help have no visible way in.

**Goals:** a person can report a problem without a GitHub account, cite prumo in one click, and find the repository when they
want it.

**Never:** a pop-up, banner, badge or reminder; a star count; a star asked for by the AI, the MCP server or its guide; anything
given in return for a star; any of this on the screening, extraction or consensus screens.

**Not in this work:** a DOI, translations, contributor credits, a public web page.

## 2. What the person sees

The page sketch below is superseded by section 9, which fixes the About section's look and copy. The menu still holds.

User menu, the group above "Sign out":

```
  Report a problem or suggest an idea     opens the feedback form the app already has
  Cite or contribute                      opens Settings → About
  Open source on GitHub  ↗                opens the repository in a new tab
```

They replace "Help & support". The bug icon beside the menu stays: same form, faster to reach.

Settings gains a fourth section, **About**, at `/settings?tab=about`:

```
  About prumo
  prumo is free and open-source software (AGPL-3.0).            View the code on GitHub ↗

  How to cite
  [ Vancouver | BibTeX | RIS ]                                                    [Copy]
  <Author>. prumo [software]. <Year> [cited 2026 Dec 27].
  Available from: https://github.com/raphaelfh/prumo

  Contribute
  Report a problem or suggest an idea      No GitHub account needed.              [Open form]
  Suggest an extraction template           Tell us which one your field uses.     [Open form]
  Improve the text or the code             How to propose a change.         Read the guide ↗
  Ask or discuss                           Public forum. Needs an account.  Discussions ↗

  GitHub is public. Never post patient data, article text or unpublished results there.
  If prumo helps your work, a star on GitHub helps others find it.
```

The last sentence is plain text with one link. It is the only mention of a star in the product.

## 3. Rules

- **R1 One citation source.** `CITATION.cff` at the repository root holds author, title, licence and URLs. The app's three
  formats come from one small module, and a test fails if its values differ from the file.
- **R2 No invented facts.** No version and no DOI in the citation: the repository has no release yet. The access date is the
  day the person opens the page.
- **R3 Nothing calls GitHub.** Links only. No GitHub script, image or request loads in the app, so opening prumo tells GitHub
  nothing about the person.
- **R4 Safe links.** A new tab, `noopener noreferrer`, and no project, article or user id in the address.
- **R5 The form is the same one.** All "Open form" actions use `FeedbackDialog`. "Suggest an extraction template" opens it with
  the type already on "suggestion". Reports go to the private Linear team, not to GitHub.
- **R6 Accessible.** Links that leave the app say so to a screen reader; the format choice works from the keyboard; copying is
  announced. All copy lives in `frontend/lib/copy/`.

## 4. In the repository

- `CITATION.cff`: GitHub then shows "Cite this repository" by itself.
- `CONTRIBUTING.md`: a first section for people who do not code (report, suggest a template, fix wording, cite), and the
  outdated Node version corrected (it says 18; the README says 24).
- The three issue templates: one line at the top, "This page is public. Do not paste patient data, article text or unpublished
  results."
- README: a short "How to cite" section.

Public settings of the repository, changed only with the owner's separate yes:

- Description, today "Review Hub - FastAPI Backend for Systematic Literature Review", becomes "Open-source platform for
  systematic reviews and meta-analyses: search, screening, data extraction and risk of bias, with an audit trail".
- Topics, today none: `systematic-review`, `meta-analysis`, `evidence-synthesis`, `prisma`, `risk-of-bias`,
  `data-extraction`, `research-software`, `mcp`.

## 5. Approaches

1. **Menu items plus an About section in Settings (picked).** Settings already has sections and a layout for them, so no new
   page or route. Costs one more section.
2. **Menu links only, everything else on GitHub.** Smallest, but sends people without an account to a developer page and
   hides the citation, which matters most to researchers.
3. **A row on the projects page, as ASReview does.** More visible, but takes working space on every visit.

## 6. Tests

- Menu: the three items; the first opens the form, the second goes to `/settings?tab=about`; no placeholder left for help.
- About: each format shows and copies its text; the date is the day of opening; every external link meets R4.
- Citation values equal `CITATION.cff`; the file is valid against the CFF 1.2.0 schema (checked once, by hand).
- The feedback form starts on "suggestion" when asked, and on "bug" as today otherwise.
- `UserMenu.test.tsx` changes by design. A visual check of the menu and the section, wide and on a phone, light and dark.

No backend, database or API change.

## 7. Decided by the owner, and later

- Approved on 2026-12-27, up to `dev`. Sole author, "Haddad RF", year 2025.
- When other people contribute, the author line becomes "Haddad RF, prumo contributors": a group author, as ASReview, JASP
  and pandas use, so the citation does not change with each new person. "et al." is never stored; the journal's style adds it.
- Later, if wanted: a first numbered release and a DOI through Zenodo, which needs the owner's own authorization there.

## 8. Order

One slice, built after the two slices of `2026-12-27-mcp-skill-feedback-design.md`, in its own worktree. It shares no file with
them, so either order would work; waiting only keeps one merge at a time.

## 9. Look of the About section (owner's choice, 2026-12-27)

The first build used the settings form rows; the owner found it hard to read. It becomes a reading page:

- One column, at most 640px. Three text sizes: page heading 24px, section heading 18px, text 14px; the citation itself 16px.
- "About prumo": one line and the link "View the code".
- "Cite prumo in your paper": one bordered box with the format switch, the citation as selectable text, and a filled "Copy citation" button under it.
- "Help prumo improve", "You do not need to code.": two bordered lists with one hairline between rows. "Here, without a GitHub account": report a problem or idea, suggest an extraction template. "On GitHub, with an account": the privacy warning first, inside the box, then the guide and Discussions.
- A row: neutral icon, title, one line of text, the action at the right (under the text on a phone). Only the action is clickable.
- Links and actions use the `info` text color with an arrow; the warning uses the `warning` tint, an icon and words. Icons stay neutral, without tiles.

R1 to R6 and the behaviour do not change.
