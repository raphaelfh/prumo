---
status: approved
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Overview: one thing first

**Status:** approved by the owner from a before/after image on 2026-12-27. The actions, their order and the cards' figures were
extended on 2027-01-01, so that the page leads from an empty project to Reporting.

## Why

Fifteen lines of the same 13px text: "9 to screen" (your work) looks like "5 exclusion reasons" (a fact). The next step is a bare button that does not say why. The view shows its own name twice and never the project's.

## What changes

- **O1 Heading.** The view's heading is the project name (24px, semibold), in place of the second "Overview". The top bar still says Overview.
- **O2 Next step.** One lightly tinted panel: the reason with its count (16px), then the phase or "Next step" in muted text, and the same button at the right (below on a phone). The server sends the figure with the action; the page counts nothing. With nothing to do: one sentence, which says whether records still wait for other people, no tint, no button.
- **O3 Cards.** Same six cards, same order. Title 14px, dark, and a link to its section. One lead figure (20px). A thin bar where the server gives a part and a whole. Everything else in one or two muted 13px lines.
- **O4 Waiting on you.** A warning-toned chip with these words on Screening and Full text when the caller has records to screen or to settle.
- **O5 Kept rules.** Personal work and team progress stay in separate labelled groups and are never summed. One request per load, one filled button. A viewer gets no action, no chip and no personal figure. A caller learns of a conflict only through their own count.

| Card | Lead | Bar | Muted lines | Link |
|---|---|---|---|---|
| Protocol | "1 field left", or "All needed fields filled" | filled of needed | under the bar, while some are missing, "Needed fields: 13 of 16 filled"; criteria and reasons (or "No eligibility criteria yet"); "3 to register" when above 0 | `?tab=protocol` |
| References | "25 references", the copies left out | none | "28 found, 3 duplicates removed", the two figures of Reporting, when some were removed; groups of possible duplicates, for a manager | `?tab=articles` |
| Screening | "9 to screen"; at 0 with conflicts, "3 to resolve"; at 0, "You answered 55", or "Nothing to screen" with no answer; viewer: "12 of 25 decided" | decided of enrolled | the figures the lead does not show; "Waiting for a second person" while fewer are decided than the caller answered | `?tab=screening&screeningTab=title_abstract` |
| Full text | the same | the same | the same, plus the full texts that still need a PDF | `?tab=screening&screeningTab=full_text` |
| Data extraction, Quality | "0 of 5 published"; "No included reports yet"; "No template yet" | published of included | included reports when the lead does not show them | `?tab=extraction`, `?tab=quality` |

A state that is a sentence ("Screening has not started.") stays 13px: only figures are large. No bar when the whole is 0.

Before anyone chose who decides, a reviewer's records already wait: the card shows their figures with "Screening has not started."

A full text needs a PDF while it has no file and no outcome. One that is excluded or Not retrieved waits for none. The full-text list counts the same set.

When the figure a reason counts is null or 0, the panel says only "Next step", with no second line.

The screening bar is the team's: it sits in the team group, above "12 of 25 decided" (under it for a viewer); the PDF note has its own line below.

The first action that applies is the one shown. Personal work comes before the team's; a viewer gets none. The order is
`app/services/project_overview_actions.py`.

| Action | For | Reason |
|---|---|---|
| import_references | who may add | "No references yet": the empty project, with Search PubMed, Import references, Add manually and how far the protocol is |
| resolve_conflicts | who settles | "3 records to resolve", both phases together |
| screen_title_abstract, then screen_full_text | reviewer | "9 records to screen", "3 full texts to screen" (those with a PDF) |
| attach_missing_pdfs | reviewer | "2 full texts still need a PDF" |
| plan_eligibility | manager | "No eligibility criteria yet" |
| compare_duplicates | manager | "6 groups of possible duplicates to compare" |
| set_up_screening | manager | "Screening has not started" |
| set_up_extraction | manager | "5 included reports" |
| extract_reports; open_included_reports | reviewer; manager | "4 reports for you to extract"; "5 included reports are not published yet" |
| choose_quality_tool | manager | "No quality tool chosen yet" |
| assess_reports; open_quality_reports | reviewer; manager | "2 reports for you to assess"; "1 included report is not published yet" |
| open_reporting | reviewer, manager | "Every included report is published" |

## Not in this change

The Articles table (the owner prefers it as it is), the extraction header (its own review), the sidebar, tokens.

## Approaches

Restyle in place (chosen): the figures exist, only their weight changes. A dashboard with charts: more to read, nothing more to decide. Changing the shared page header first: touches every view, which the owner did not approve.

## Checks

Component tests for O1 to O5; the image check at 390, 1280 and 1440 px, light and dark; the full gate.
