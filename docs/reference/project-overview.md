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
| `plan_eligibility` | manager | no criterion of either side and no element of the question is written, and nobody chose who decides or answered a record |
| `compare_duplicates` | manager | groups of possible duplicates wait |
| `set_up_screening` | manager | nobody chose who decides |
| `attach_missing_pdfs` | manager | a full text needs a PDF |
| `publish_form` | manager | articles are included and the form has questions, but none that is published |
| `set_up_extraction` | manager | articles are included and there is no form, or one without a question |
| `publish_extraction` | manager, consensus | the answers of an article are being compared, or everybody has finished it (`articles_ready_to_compare`), or the caller finished one they have to themselves (`others` is `none`) |
| `extract_reports` | manager, reviewer | an included article is not finished by the caller |
| `choose_quality_tool` | manager | every included article has a published extraction and there is no quality tool |
| `publish_quality`, `assess_reports` | as for the extraction | the same, for the assessments |
| `open_reporting` | manager, reviewer | every record has an outcome and every included article is published in both stages |

Until somebody chose who decides, a manager gets the steps of the set-up and not the records to screen.
Only somebody who may compare the answers is told that everybody finished an article. What waits for a
colleague is no step.

With no step left, the page says whether records or included articles still wait for other people.

An empty project shows the ways to get references (`components/articles/ProjectEntryActions.tsx`) and how
many needed fields the protocol has left. A viewer is offered none of them and reads who can.

## What the cards count

- **References**: the identification figures of Reporting (`services/prisma_service.identification`): found,
  duplicates removed, and what is left. Managers also see how many groups of duplicates wait.
- **Screening, Full text**: the caller's own work and the team's progress, in separate groups and never
  summed. `answered_by_you` is the caller's own count. "Waiting for a second person" compares it with the
  team's decided count, so it tells nobody of a colleague's answer or of a conflict.
- **Full texts that need a PDF**: no main file and no outcome. One that is excluded or Not retrieved waits for
  none. The full-text list uses the same rule (`lib/screening/pdfFilter.ts`, `needsPdf`).
- **Data extraction, Quality assessment**: published of included.

The guards behind these figures are in [`backend/AGENTS.md`](../../backend/AGENTS.md).
