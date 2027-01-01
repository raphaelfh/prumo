---
status: accepted
last_reviewed: 2026-12-26
owner: '@raphaelfh'
adr_number: '0027'
---

# Protocol versions

> **Status:** Accepted · Date: 2026-12-22 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A
> **Amended:** 2026-12-26, see the two amendments after "Decision Outcome"

## Context and Problem Statement

A review's protocol (PICOTS, eligibility criteria, study design, review type, funding and the rest of the page) was one mutable row. Three surfaces write it: the Protocol page, the REST endpoints and the MCP tools an AI agent uses. Nothing recorded who changed what, an AI draft could not be told from a person's text, a wrong save could not be undone, and a reviewer could not say whether the eligibility criteria changed after screening began. `protocol_revision` already exists, but it is a counter that AI runs and calibration are keyed by, not a history.

## Decision Drivers

- Every change to the protocol is kept, with who made it and through which surface.
- Undo must be one action, and must not rewrite the past.
- AI runs and calibration keyed by `protocol_revision` must not restart for an edit that does not change what they judge.
- Methods must be able to say what changed after screening began, and since when changes are recorded.
- A project that predates versions must lose nothing.

## Considered Options

- **A.** A git-like store of diffs.
- **B.** Versions inside `agent_actions`.
- **C.** One shared counter for versions and `protocol_revision`.
- **D.** An insert-only table of raw snapshots, numbered per project, apart from `protocol_revision`.

## Decision Outcome

Chosen option: **D**. `protocol_versions` holds the whole protocol (the raw columns and the "send to AI" switch) per version, with `number` (1, 2, 3 without gaps), `origin`, the author or the agent connection, an optional note of at most 500 characters, `changed_fields`, `restored_from` and the counter as the version left it. A trigger refuses UPDATE and DELETE, also for the owner role, so history cannot be edited; the author foreign key is RESTRICT, so a profile with versions cannot be deleted.

- **One write path.** Every writer goes through `versioned_write`, which locks the project row, runs the write and cuts at most one version in the same transaction. A save that changes nothing makes no version. The one exception is confirming the review type: a version with `review_type` as its changed field and no text changed, because "somebody chose this" is read from the versions and a stored default alone does not say it. It moves no counter: the text the AI is sent is the same. `write_project_columns` stays the only place that moves `protocol_revision`.
- **Separate numbering.** `protocol_revision` moves for PICOTS, eligibility, study design, review type and the switch, at most once per transaction, always up. A version also exists for a funding or title edit, which must not restart AI runs or calibration, so the two numbers are different on purpose. A restore moves the counter forward when it changes a field the counter watches, never back.
- **No approval step.** A version is a record, not a gate. A restore is cheaper than a confirmation nobody reads, and history says what happened, never that something was "approved". Origins are `edit`, `ai_draft`, `agent`, `restore`, `baseline` and `external`. An AI draft writes through the same path, as an `ai_draft` version, and fills only empty fields.
- **The starting point is made at the next change.** A project with no versions gets none when this ships. The first change keeps the stored protocol as version 1 (`baseline`) and the change as version 2, so nothing has to be backfilled and no old row is rewritten.
- **An outside change is kept under its own origin.** If the live row differs from the latest snapshot (a change made by SQL or by older code), the next write first records that state as `external`, then its own version. A legacy-shaped value that is the same protocol in canonical form is not a change.
- **The marks are derived.** Which text an AI wrote and nobody has touched since is folded from the versions' origins and changed fields (an `external` change forgets the mark; a restore brings back the marks of the version it copies). Nothing stores it.
- **One save for the page, merged by field.** The page sends `base_version` and only the fields it edited. Different fields from two people both win; the same field answers 409 `FIELD_CLASH` with the current value. `STALE_VERSION` is for restore only, which is refused when anyone saved since the page was read. "Keep mine" sends again with the original `base_version` plus `keep`, the clashes the user saw, and a kept key applies only while its live value still equals what the user saw; otherwise it clashes again. Sending again with the 409's base would silently drop what was merged, which the design forbids.
- **The counter on the page.** The `revision` the page read returns is the project's live `protocol_revision`. A version row's `protocol_revision` is the counter as that version left it. The two can differ after a change that no version has captured yet, or when a save moves the counter without a visible change.
- **Eligibility changes after screening.** Methods reads the versions' `changed_fields`: criteria and PICOTS slot changes made after screening began (the first choice of who decides, or the first answer) count, a restore counts by the fields it changed, funding does not. It also tells when version 1 was made, because earlier changes were not recorded.

### Consequences

- Good — Every surface leaves the same trail; a restore is one action and itself a version.
- Good — AI runs and calibration keep their keys through funding, title and note edits.
- Good — Methods can state eligibility changes after screening, and the date from which they are recorded.
- Bad — Storage grows by one snapshot per save, and a protocol's first change writes two rows.
- Bad — History cannot be edited by anyone, the owner role included, and a profile that authored a version cannot be deleted; erasure needs a decision of its own.
- Bad — The versions of projects that predate this have no history before their first change, so Methods must say since when changes are recorded.
- Bad — An `external` version is dated when prumo noticed the change, so a change made outside before screening began may be counted after it.
- Bad — Rolling the release back needs a downgrade of 0105, which drops the table and with it every version.
- Neutral — The replica role and `TRUNCATE` bypass the trigger, as they do for the tables guarded by migration 0081.

## Amendment: final is a mark on a version (2026-12-26)

A manager may mark the protocol as final, record amendments to it and withdraw the mark (migration 0113, `protocol_marks`).

- **A mark, not an approval step.** It points at a version and stops nothing except "Try another question". Saves, restores, AI drafts and agent writes go on.
- **Marks are insert-only**, held by a trigger like the versions'. A withdrawal is a new mark.
- **Changes since are computed** from the marked version and the live text, never stored. Registration fields and the AI switch are not counted.
- **An amendment covers every counted change since the last mark**, none can be left out, and it cannot be withdrawn. A withdrawal is possible only while there is no amendment and before screening began.
- **`?version=final`** reads the version of the latest mark that stands; a protocol with none answers 404.
- **A mark can write a version without a save:** the starting point of a protocol with none, or an outside change not yet recorded.
- Bad — Rolling back past 0113 drops the table: the marks are lost, the versions stay.

## Amendment: a second derivation from the versions (2026-12-26)

"The marks are derived" now has a second derivation.

- `protocol_history.last_writes` gives the version that last wrote a field. The page's AI marks come from it.
- `protocol_history.ai_drafts` gives the newest AI version that drafted a field, and keeps it after a person's edit or a change made outside prumo. The Word file states from it what an AI drafted.
- Both replay the same versions. Neither result is stored.

## Pros and Cons of the Options

### A. A git-like store of diffs

- Good — Compact.
- Bad — Restoring and comparing mean replaying diffs; one bad diff corrupts every later version; nothing here needs the saving.

### B. Versions inside `agent_actions`

- Good — One table for agent writes.
- Bad — Page saves and restores are not agent actions; the log is keyed by agent, and a protocol must be readable by every member without the agent log.

### C. One shared counter

- Good — One number to explain.
- Bad — A funding edit would restart AI runs and calibration, or the counter would stop meaning "what the AI judges against".

### D. Raw snapshots in an insert-only table

- Good — A version is readable and restorable alone; comparison is a field-by-field read of two snapshots.
- Bad — More storage than diffs.

## Links

- Spec: `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`
- Related: [ADR 0023](0023-review-protocol.md), [ADR 0026](0026-sectioned-pages-are-one-column-on-a-phone.md)
