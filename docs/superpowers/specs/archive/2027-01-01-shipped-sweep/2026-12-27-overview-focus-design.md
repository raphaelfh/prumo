---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Overview: one thing first

> **Archived: historical record, not the current state.** Shipped in #1208.

**Status:** approved by the owner from a before/after image on 2026-12-27. Frontend only.

## Why

Fifteen lines of the same 13px text: "9 to screen" (your work) looks like "5 exclusion reasons" (a fact). The next step is a bare button that does not say why. The view shows its own name twice and never the project's.

## What changes

- **O1 Heading.** The view's heading is the project name (24px, semibold), in place of the second "Overview". The top bar still says Overview.
- **O2 Next step.** One lightly tinted panel: the reason with its count (16px), then the phase or "Next step" in muted text, and the same button at the right (below on a phone). The reason is read from the figures already in the response; it never says more than they do. With nothing to do: the existing sentence, no tint, no button.
- **O3 Cards.** Same six cards, same order. Title 14px, dark, and a link to its section. One lead figure (20px). A thin bar where the server gives a part and a whole. Everything else in one or two muted 13px lines.
- **O4 Waiting on you.** A warning-toned chip with these words on Screening and Full text when the caller has records to screen or to settle.
- **O5 Kept rules.** Personal work and team progress stay in separate labelled groups and are never summed. One request per load, one filled button. A viewer gets no action, no chip and no personal figure. A caller learns of a conflict only through their own count.

| Card | Lead | Bar | Muted lines | Link |
|---|---|---|---|---|
| Protocol | "1 field left", or "All needed fields filled" | filled of needed | under the bar, while some are missing, "Needed fields: 13 of 16 filled"; criteria and reasons (or "No eligibility criteria yet"); "3 to register" when above 0 | `?tab=protocol` |
| References | "25 references" | none | removed as duplicates | `?tab=articles` |
| Screening | "9 to screen"; at 0 with conflicts, "3 for a second look"; at 0, "Nothing to screen"; viewer: "12 of 25 decided" | decided of enrolled | the figures the lead does not show | `?tab=screening&screeningTab=title_abstract` |
| Full text | the same | the same | the same, plus missing PDFs | `?tab=screening&screeningTab=full_text` |
| Data extraction, Quality | "0 of 5 published"; "No included reports yet"; "No template yet" | published of included | included reports when the lead does not show them | `?tab=extraction`, `?tab=quality` |

A state that is a sentence ("Screening has not started.") stays 13px: only figures are large. No bar when the whole is 0.

When the figure a reason counts is null or 0, the panel says only "Next step", with no second line.

The screening bar is the team's: it sits in the team group, above "12 of 25 decided" (under it for a viewer); the PDF note has its own line below.

| Action | Reason |
|---|---|
| resolve_conflicts | "3 records need a second look" (the phase whose conflicts the server chose: full text first) |
| screen_title_abstract, screen_full_text | "9 records to screen", "3 full texts to screen" |
| attach_missing_pdfs | "2 full texts have no PDF" |
| plan_eligibility | "No eligibility criteria yet" |
| set_up_screening | "Screening has not started" |
| set_up_extraction, open_included_reports | "5 included reports" |
| import_references | "No references yet" |

## Not in this change

The Articles table (the owner prefers it as it is), the extraction header (its own review), the sidebar, tokens, the API.

## Approaches

Restyle in place (chosen): the figures exist, only their weight changes. A dashboard with charts: more to read, nothing more to decide. Changing the shared page header first: touches every view, which the owner did not approve.

## Checks

Component tests for O1 to O5; the image check at 390, 1280 and 1440 px, light and dark; the full gate.
