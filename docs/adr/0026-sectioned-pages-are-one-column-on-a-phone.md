---
status: accepted
last_reviewed: 2026-12-21
owner: '@raphaelfh'
adr_number: '0026'
---

# Sectioned pages are one column on a phone

> **Status:** Accepted · Date: 2026-12-21 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

Protocol, Configuration and User settings each hand-rolled the same rail beside the body, with three slightly different breakpoints (container `42rem` twice, viewport `md` once). On a 390px phone the older build kept the 224px rail, so the body had half the screen. Even after the rail folded to a strip, the pages kept an empty header band, a breadcrumb that truncated the current page before its ancestor, 28-36px touch targets and no scroll-into-view for the active section.

## Decision Drivers

- A phone layout must be one column, with the current page named.
- One implementation per pattern, so a fix reaches every page.
- Touch targets reach 44px on a coarse pointer without changing desktop pixels.

## Considered Options

- **A.** Per-page fixes.
- **B.** One `SectionLayout` primitive (rail at >= 42rem of room, scrolling strip below), plus coarse-pointer bumps in the primitives and header fixes.
- **C.** A section `<select>` or sheet instead of a strip.

## Decision Outcome

Chosen option: **B**. `components/settings/SectionLayout.tsx` owns the container (`@[42rem]/section`), the strip, scroll-into-view of the active item and the 44px coarse targets; `ProtocolDocument`, `ProjectSettings` and `UserSettings` pass their items. A strip keeps every section one tap away and visible at once, where a select hides them. `check_ui_primitives.py` (`section-rail-fork`, zero baseline) fails a hand-rolled `w-56` rail on a `@[42rem]` query. Touch: painted size and touch target are separate. `Button` sm/xs/icon and the tab pills paint 36/32px on a coarse pointer and reach 44px through a transparent `after:` box (`ui/touch.ts`); `SectionNavRail` rows and disclosure rows are rows and carry `min-h-11`; `Checkbox` and `Switch` grow their hit area through a pseudo-element. Page actions live in the top bar's slot, so no bar is reserved for them. The top bar's right slot is content-sized below 48rem and the project crumb is capped so the section name stays whole. Dialog footers pad with `env(safe-area-inset-bottom)` and the viewport meta carries `viewport-fit=cover`. Rules: `frontend-ux` § 10.

### Consequences

- Good — Every sectioned page is one column on a phone and cannot drift apart.
- Good — Desktop at >= 1024 is unchanged, except User settings rail padding aligning with the other two pages.
- Bad — Swipe-to-close is not offered: the sheet primitive has no gesture support and a gesture library is out of scope.

## Addendum: dark ramp and pills

The dark theme is one cool ramp (recessed sidebar 220 45% 3.5%, page 215 26% 7%, card 9%, popover/dialog 11.5%, fills 217 19% 15%, hairline 216 14% 21%) defined in `index.css` `.dark` and pinned by `tokens.contrast.test.ts`; `ProjectSidebar` and `ArticleFormSteps` use `bg-sidebar`. Tabs and view switchers are pills (`ui/pill.ts`); the phone strip is text only.
