---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Project overview

The first page of a project. It tells each person the one next thing to do, from an empty project to
Reporting, and where the project stands. One read, `GET /api/v1/projects/{id}/overview`; the page counts
nothing itself. Backend paths are under `backend/app/`, frontend paths under `frontend/`.

## Where a project opens

`/projects/:id` and an unknown `?tab=` are the Overview (`lib/projectSection.ts`); the address is not
rewritten. A new project made from "I already have references" opens on Articles by `?tab=articles`, one made
from an idea on the protocol (`hooks/useCreateProject.ts`).

## The next step

The first row that applies is the one shown. The order and the links are
`services/project_overview_actions.py`; the words are `components/overview/OverviewNextAction.tsx`. A
viewer gets none.

| Action | For | Shown while |
|---|---|---|
| `resolve_conflicts` | who settles | records wait for the caller to settle, both phases together |
| `screen_title_abstract` | reviewer | records wait for the caller |
| `screen_full_text` | reviewer | full texts with a PDF wait for the caller |
| `attach_missing_pdfs` | reviewer | the caller's full texts that are left have no PDF |
| `import_references` | manager | there are no references |
| `plan_eligibility` | manager | not every article was selected outside prumo, no criterion of either side and no element of the question is written, and nobody chose who decides or answered a record |
| `compare_duplicates` | manager | groups of possible duplicates wait |
| `set_up_screening` | manager | nobody chose who decides, and not every article was selected outside prumo |
| `attach_missing_pdfs` | manager | a full text needs a PDF |
| `publish_form` | manager | the review has articles and the form has questions, but none that is published |
| `set_up_extraction` | manager | the review has articles and there is no form, or one without a question |
| `publish_extraction` | manager, consensus | the answers of an article are being compared, or everybody has finished it (`articles_ready_to_compare`), or the caller finished one they have to themselves (`others` is `none`) |
| `extract_reports` | manager, reviewer | an article of the review is not finished by the caller |
| `choose_quality_tool` | manager | every article of the review has a published extraction, there is no quality tool, and prumo offers one for the type of review or nobody chose the type (`quality_tool_fits`) |
| `publish_quality`, `assess_reports` | as for the extraction | the same, for the assessments |
| `open_reporting` | manager, reviewer | screening does not have to start first (`set_up_screening`), every record has an outcome and every article of the review is published in both stages, or in extraction alone where prumo has no quality tool for the type of review and nobody chose another. It says how many published assessments have required questions without an answer |

The articles of the review are the included ones and those selected outside prumo that screening did not
exclude. In each stage the included ones come first; the step for the others says that they were selected outside prumo
(`outside`) and opens the list with that scope.

While a duplicate check is on its way (`references.checking_duplicates`), nobody is sent to screening or to
compare duplicates: the page says that duplicates are looked for and reads itself again until the check ends.

Until somebody chose who decides, a manager gets the steps of the set-up and not the records to screen.
Only somebody who may compare the answers is told that everybody finished an article. What waits for a
colleague is no step.

With no step left, the page says whether records or articles of the review still wait for other people.

An empty project shows the ways to get references (`components/articles/ProjectEntryActions.tsx`) and how
many needed fields the protocol has left. A viewer is offered none of them and reads who can.

## What the cards count

- **References**: the identification figures of Reporting (`services/prisma_service.identification`): found,
  duplicates removed, and what is left. Managers also see how many groups of duplicates wait.
- **Screening, Full text**: the caller's own work and the team's progress, in separate groups and never
  summed. `answered_by_you` is the caller's own count. "Second answers pending" compares it with the
  team's decided count, so it tells nobody of a colleague's answer or of a conflict.
- **Full texts that need a PDF**: no main file and no outcome. One that is excluded or Not retrieved waits for
  none. The full-text list uses the same rule (`lib/screening/pdfFilter.ts`, `needsPdf`).
- **Data extraction, Quality assessment**: published of included, and of the published assessments those with a
  required question without an answer (`services/required_answers.incomplete_assessments`, as in Methods).

The guards behind these figures are in [`backend/AGENTS.md`](../../backend/AGENTS.md).
