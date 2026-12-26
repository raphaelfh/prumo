---
status: stable
last_reviewed: 2026-12-26
owner: '@raphaelfh'
---

# Protocol facts

Other modules read the protocol here and nowhere else. The stored columns of `projects`
belong to the protocol modules; everybody else gets frozen facts.

## Calling it

- Backend: `protocol_facts_service.protocol_facts(db, project_id, at=None)`. Without `at`
  it reads the live text, with `at=<n>` the saved version `n`, with `at="final"` the version
  marked final. It never writes and **checks no membership**: its caller has already passed
  the project's gate.
- HTTP: `GET /api/v1/projects/{project_id}/protocol/facts?version=<n>` or `?version=final`,
  for any member of the project.
  - 403: not a member, or no such project.
  - 404: no such version in this project, or `final` with nothing final.
  - 422: `version` is neither a number in range nor the word `final`.

The facts themselves are described in `backend/app/schemas/protocol_facts.py`, whose
descriptions name the stored field of each.

`review_type` is null until somebody chooses or confirms it: a stored default nobody
picked is not reported.

## The final version

A manager may mark the protocol as final, later record amendments, or withdraw the mark.

- `at="final"` (`?version=final`) reads the version of the mark in force: after an
  amendment, the amendment's version.
- With nothing final (never marked, or withdrawn) it is a 404 (`NotFoundError`). The caller
  then says that nothing is final and lets the person choose; it does not read the live
  text silently.
- `final`, on every read, is the mark in force **now**, also when an older version is read;
  null when nothing is final. It holds:
  - `version`: the version marked, by the mark or its newest amendment;
  - `date`: when that mark was made;
  - `amendment`: 1 for the first amendment, null for the first mark;
  - `changed_since`: how many fields of the live text differ from the marked one. Study
    designs are one field; registration details and the AI switch are not counted.
- A caller that stores a result of `at="final"` keeps `final.version`, which is always
  exact: a saved version never changes.
- "Final" blocks no module. The protocol page's "Try another question" is refused while
  the protocol is final.

## What `version` means on the live read

It is the latest saved number (null before the first change), and the text can be newer: a
save may land during the read, or the project may have changed outside the versions. A
caller that stores the number does one of two things:

- takes the project lock first, in the same transaction
  (`ProjectRepository(db).lock_for_update(project_id)`), then reads. That shuts out other
  saves, but not a change made outside the versions;
- or reads again at that number (`at=<n>`), which is always exact and is the only way over
  HTTP. While `version` is null, nothing is saved yet and there is no number to read.

## Criterion id and `criteria_hash`

Rule number **1** (`CRITERION_RULE`) stands in front of both, as `1-<hash>`:

1. Drop zero-width spaces (U+200B), soft hyphens (U+00AD) and BOMs (U+FEFF), normalize to
   NFC and collapse every run of white space to one space.
2. Case-fold it.
3. Normalize to NFC again.
4. Hash `include` or `exclude`, a line break and that text (SHA-256, first 16 hex digits).

`criteria_hash` is the same hash over the sorted unique ids, one per line; null without
criteria. Other modules store these values: a change to the rule needs a new number.

| Change | id | `criteria_hash` | `revision` | `version` |
| --- | --- | --- | --- | --- |
| Move a criterion to another element | same | same | moves | moves |
| Change case or spacing of a criterion | same | same | moves | moves |
| Reword a criterion | new | moves | moves | moves |
| New element description, study design or review type | – | same | moves | moves |
| Confirm the review type | – | same | same | moves |
| New title, question, databases, dates or strategy | – | same | same | moves |
| Edit criteria or study design notes, or turn the AI switch | – | same | moves | moves |

## Writing the first criteria

`protocol_facts_service.set_criteria`, and over HTTP
`POST /api/v1/projects/{project_id}/protocol/criteria` (manager only).

- It writes **general** criteria only (`include`, `exclude`), as one version.
- It is refused with 409 `PROTOCOL_HAS_CRITERIA` once the protocol has any criterion, in
  any element or in the general lists. Notes and other text are not criteria.
- The function checks no role and does not commit: the caller has passed the manager gate,
  and commits.

## The boundary check

`scripts/fitness/check_protocol_boundary.py` fails when a module outside the ones it names
reads a protocol column, or calls `snapshot_of`. Its docstring says what it cannot see.

- A new read: use `protocol_facts`. Do not add a line to the `.baseline` file; it only
  shrinks.
- `Listed read is gone`: the read moved; delete its line.
