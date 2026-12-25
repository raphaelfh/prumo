---
status: accepted
last_reviewed: 2026-12-25
owner: '@raphaelfh'
adr_number: '0029'
---

# Certain duplicates are removed by rule

> **Status:** Accepted · Date: 2026-12-24 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

A review that searches several databases imports the same report more than once. Until now every possible copy waited for a manager. Many copies need no judgement: two records with one PubMed ID are one report. The [screening design](../superpowers/specs/2026-12-24-screening-rethink-design.md) (3.3, rules 10 to 13) takes the certain ones out before anybody screens.

A removal nobody asked for must not lose a person's work, and must be possible to see, undo and report.

## Decision Drivers

- Nobody reads a certain copy twice, and nobody has to approve it first.
- Nothing a person decided is changed by a rule.
- Every removal says who or what made it, and can be undone.
- PRISMA and Methods count from stored rows.

## Considered Options

- **A.** A person approves every pair, certain ones in one batch.
- **B.** Certain copies are removed by a rule; possible ones wait for a person.
- **C.** The rule removes everything above a similarity threshold that the team sets.

## Decision Outcome

Chosen option: **B**. A leaves a step before screening that asks for no judgement. C removes records on similarity alone, and the design leaves user-set thresholds out.

### What the rules remove

A project is checked whole, after each import and when a manager opens Screening and no check has run on today's rules. The rules are in `backend/app/services/duplicate_rules.py`. Two records are a certain copy when they have:

- the same PMID; or
- the same DOI, title similarity of at least 0.90, years at most one apart or unknown, and no conflict of first author or first page; or
- the same normalised title of at least 20 characters, the same year, first author, journal, volume and first page, all known, and no conflicting PMID or DOI.

A weaker match waits for a person. A correction or retraction notice is never paired with its article. A preprint and its article, or a conference abstract and its article, are never paired, except when the PMID or DOI is the same, and then they wait. Two conference records are never certain.

A removal writes a verdict. It deletes nothing and merges no fields: the record, its files and its fields stay as they were.

### What a rule may never touch

- A record with a title and abstract answer that counts, a full-text answer or ruling, an extraction run (quality assessment included) or an extraction instance.
- A record in an active external selection, with a live link to a study, or in a suspected-overlap flag of any status.
- A pair a person has called different, or has reopened with Undo. Nothing is removed from the whole group of certain copies that holds such a pair.
- A pair whose latest verdict is already duplicate or different.

A record of the first two kinds is also the one kept. A copy goes only when it matches the kept record directly. When only the copy was enrolled in screening, the check enrols the kept record, unless that record is in an active external selection.

### How to undo

A manager opens **Duplicates**, then **Resolved**. A rule's removal reads "Removed by rule", and **Undo** brings the record back. Undo writes a `cleared` verdict in the manager's name; no row is edited or deleted. The pair waits again, against the record that stands for the other one if that was merged since, and no rule removes it after that. An enrolment the check added to the kept record stays.

### Rule versions

Each removal stores the rule that matched, the rule version and the title similarity. Any change to what the rules answer raises `RULE_VERSION`. A check made under another version reads as outdated, and is run again when a manager opens Screening. A new version does not take back an earlier removal. Methods counts removals by rule and by a person, and names the newest rule version among the removals in force. PRISMA counts both as duplicate records removed.

### Consequences

- Good: certain copies leave screening without a step for anybody.
- Good: each removal can be traced to a rule and undone.
- Bad: what only the removed copy had, a PDF for one, is not moved to the kept record.
- Bad: PubMed import stores only the first publication type, so a congress abstract typed otherwise first is not seen as one.
- Bad: a record typed by hand is compared at the next check, not when it is saved.
- Good: extraction work, an answer, an external selection, a study link and an overlap flag are safe both ways. Work started before a check keeps its record; work started after it is refused on a record the check just removed. A removed record that already has a run or an instance still opens.
- Bad: the protection of a restored record ends when the other record of that ruling is deleted, since the ruling is deleted with it.
- Bad: calibration withholds the AI's verdict on a record in a waiting group, because merging a copy that was answered differently reopens it. A copy imported later can still reopen a record whose verdict a manager already read.
- A check that fails, or is lost for 30 minutes, reads as failed. Nothing retries it; a manager asks again.

## More Information

- Related: [screening design](../superpowers/specs/2026-12-24-screening-rethink-design.md), [engine plan](../superpowers/plans/2026-12-24-screening-rethink-dedup_engine.md).
