---
status: stable
last_reviewed: 2026-12-28
owner: '@raphaelfh'
---

# Screening architecture

How the AI takes part in title and abstract screening: what is stored, who sees what, and which
module decides. The reasons are in [ADR 0032](../adr/0032-ai-takes-part-in-screening.md); the
guards every change must keep are in [`backend/AGENTS.md`](../../backend/AGENTS.md). Paths are
under `backend/app/`.

The AI is off until a manager turns it on. It reads beside the people who decide. It changes no
outcome, no count, no PRISMA box and no list of included records. Full text has no AI.

## Tables

All are backend-only: no client reads them.

| Table | One row is | Changes |
| --- | --- | --- |
| `screening_policies` | one choice of a phase: who decides, `ai_match`, `line` | append-only |
| `screening_ai_consents` | one time a manager let the AI read: engine, whose key, `identity`, `record_limit` | once, when it ends (`ended_at`, `ended_why`) |
| `screening_ai_runs` | one list of records to read under a consent | only `cancelled_at` |
| `screening_ai_suggestions` | what one run found on one record: `criteria`, `match`, `input_hash`, `generation_snapshot` | append-only |
| `screening_ai_views` | one result shown to one person: `what`, `show_now`, `first_seen_at` | append-only; the first time stands |

The outcomes of a reading are `read`, `no_abstract` and `failed`. Rows with the outcome `ok` come
from the pre-screen that prumo had before; they are counted in Methods as earlier runs and never
shown. `ai_suggestion_id` and `ai_visible_at_decision` on `screening_decisions` and
`screening_arbitrations` are history too: nothing writes them, and each such answer has a view
`earlier`.

## Consent and reading

`services/screening_ai_reading.py` makes the offer, takes the consent and makes the runs;
`services/screening_ai_runner.py` reads.

- A manager sees the offer (how many records, the model, whose key) and sends it back. If it is no
  longer the offer, the consent is refused with the new one. The key is the manager's own or the
  project's, never the deployment's.
- The limit is the records to read at that moment and half as many again, at least 500 more.
- Sent: the review question, the numbered criteria, and the record's title, abstract, year,
  language and publication type. Not sent: authors, journal, answers, notes, key terms.
- Records without an answer are read first, in the shared starting order. A copy that waits for a
  duplicate ruling is not read, nor a record that was selected elsewhere and has no outcome.
- Records that an import adds are read after the duplicate check has ended, under the same consent.
  A manager may ask for them sooner.
- Before each call the runner asks again: is the consent open, is the AI still on, is the person
  still a manager, is the limit kept, are the criteria the same, is the key there.
- A record that fails is tried twice, then only when a manager asks. Five failures in a row stop
  the reading until a manager presses Continue.

## What a reading holds

`services/screening_ai_checks.py`, without a database or a model.

- Each criterion gets a verdict: met, not met, unclear or not mentioned. A quote counts only when it
  stands in the text that was sent. A verdict whose quotes are not found becomes unclear, and the
  loss is stored with it.
- The match is the model's overall rating, 0 to 100 (`MATCH_RULE`).
- A reply that leaves a criterion out, or gives one twice, is a failed reading.

**Identity** (`reading_identity`) is what the AI was asked: the engine, the prompt, the match rule,
the question and the criteria. `input_hash` is the text of the record that was sent. A reading is
today's when both are the same as now; otherwise it is outdated (`screening_ai_results.standing`).
The lists then give no match for it. The opened record still gives its match, quotes and sentence,
said to be from before the change and without a place among the other records. Changed criteria also
stop the reading until a manager consents again. Criteria put back as they were bring the old
readings back, and a line set by hand with them.

## Who may see a result

`screening_ai_results.may_see` is the only rule.

| | One person decides | Two people decide |
| --- | --- | --- |
| Before the person's own answer | only that record, on Show now, marked | never |
| After it | yes, also when the answer was withdrawn | once the record is decided or in conflict |

- Never for a viewer, never while the AI is off, never in the minutes an answer is held. A manager
  has no other right than a reviewer.
- A reply that hides a result never says why: not read, not yet for you and waiting for a colleague
  read the same.
- `services/screening_ai_show.py` makes the replies. The view is stored and committed before the
  reply is sent.
- "After seeing the AI" is `screening_ai_differences.had_seen`: a view of that person on that record,
  no later than their answer.
- How far the reading is, and the line, are served to every member. Why a reading stopped is told to
  a manager only.

## The line

`services/screening_ai_line.py`. It parts more from less relevant records, and exists only while the
AI is on and one person decides.

- Suggested from 10 kept records on (include or maybe), of those with a reading of today: at most 5
  in 100 of them fall below it. A match at the line is above it.
- A manager may set it by hand. That counts while the AI is asked what it was asked then.
- It labels records that the person may see. It hides and excludes nothing.
- How many kept records are above it is not given while fewer than 10 are kept.

## Second look

`services/screening_ai_differences.py`. A record excluded at title and abstract is listed when a
reading found nothing that speaks against it (a verdict against that lost its quote counts as
against), nobody behind the outcome had seen a result before, and
nobody answered its full text. The reading is the newest one at the time of the answer, or a later one.

- It is listed only for somebody who may see the result and can act on it. The list gives the way to
  settle it: their own answer again where they may change it, else a ruling.
- An answer or a ruling after seeing it settles it, the same one too. A newer reading does not.
- `decide` and `arbitrate` in `services/screening_review_service.py` accept it only from somebody
  who was shown it there (`shown_difference`).

## Methods

`services/screening_ai_methods.py` counts rows at each read; nothing is kept as a total. Every member
gets the same figures: what was read, answers before and after seeing a result, second looks, moves of
the line, and how often the outcome fitted the findings.

- An answer counts only on a record that has an outcome.
- The second look and the agreement are null, for everybody, while a title and abstract record waits
  for an answer, or while a record that the AI read has no outcome, such as one selected elsewhere.
  The Methods text then says nothing of them.

## Endpoints

`api/v1/endpoints/screening_ai.py`, under `/api/v1`.

| Route | Who | What |
| --- | --- | --- |
| `GET /projects/{project_id}/screening/ai` | member | how far the reading is, and the line |
| `GET /projects/{project_id}/screening/ai/offer` | manager | what a consent would let the AI read |
| `POST /projects/{project_id}/screening/ai/reading` | manager | read what is not read, or continue |
| `PUT /projects/{project_id}/screening/ai/line` | manager | set the line, or go back to the suggested one |
| `POST /projects/{project_id}/screening/ai/results` | member | the match beside answered records |
| `POST /projects/{project_id}/screening/ai/differences` | member | the records for a second look |
| `POST /screening/assignments/{assignment_id}/ai-findings` | member | the findings and quotes of one record |

The AI is turned on and off with who decides: `PUT /projects/{project_id}/screening/policy`.
`GET /projects/{project_id}/screening/ai-run` and `GET /projects/{project_id}/screening/calibration`
give a fixed reply to pages loaded before the AI match.
