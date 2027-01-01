---
status: accepted
last_reviewed: 2026-12-28
owner: '@raphaelfh'
adr_number: '0031'
---

# One log of searches, and one rule that counts from it

> **Status:** Accepted · Date: 2026-12-28 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

A review must say what it searched, where, when and how, and how many records each source gave. prumo knew only imports: a file or a run that brought records in. An import does not say which database was searched, and one article found by two databases was one record, so the copy that PRISMA asks for was not seen.

The [search module design](../superpowers/specs/2026-12-24-search-module-design.md) (section 5) adds the search itself. This record says where searches are kept and how records are counted from them. It was written after the parts were built.

## Decision Drivers

- The same figure for a source in Counts, the diagram, the Methods text and the search report.
- No duplicate that nobody had, and no total below the articles of the project.
- A project from before the log keeps its figures.
- A search that was logged by mistake can be taken out, and stays traceable.

## Considered Options

- **A.** One log of searches on the import tables that exist, and one statement that counts from the stored events.
- **B.** A count per import: add up what each file or run brought in.
- **C.** A count that the team types for each source.

## Decision Outcome

Chosen option: **A**. B counts a file again when it is imported twice, and a new search of the same source counts its old records again. C cannot be checked against the records, and goes out of date with the next import. What the source reported is still kept with each search, as *found*, and never enters the count.

### One log

`search_runs` holds one row for each search of one source, made in prumo or elsewhere. An import points to its search (`article_sync_runs.search_run_id`), and its events (`article_sync_events`) keep the id that the source gave each record. There is no second import path and no second ledger. The `source` of an import stays its channel, how the records came in; the `source` of a search is where they were searched.

A search is corrected or withdrawn, not deleted. A withdrawn one counts nowhere, and its articles stay.

### The counting rule

`identified_by_source` (`backend/app/services/search/identified.py`) is the only implementation. It is one SQL statement, and it stores nothing.

- Each article of the project has one **origin** and counts once, under that source.
- Each **further record** that a live search found counts once more, under the source that found it. So an article that two databases gave is two records identified and one duplicate removed.
- A **strong** id is one the source gave (a PMID, an NCT number, the database's own number). It names one record of that source, whatever the number of searches that found it.
- A **weak** id is missing or was made by prumo (a fingerprint of the row, a Zotero key). It only tells apart the rows of one import, so where a source holds an article by weak ids alone, the import with the most of them counts, not the sum.
- Searches that were withdrawn are left out.
- A file whose source nobody named counts its copies too, as *Source not recorded*. PRISMA 2020 counts every record found and asks for the number of each source only "if feasible". Each such file is a source of its own, and the same file again is not. A Zotero import with no search counts only its articles: it matches by item key alone, so it leaves out no copy of a record from elsewhere.

### Searching in prumo is a goal

The roadmap once listed direct database search as a non-goal. That is reversed: PubMed and ClinicalTrials.gov have open interfaces and are searched in prumo. The licensed databases are searched on their own sites, and that search is logged here with its files.

### Consequences

- Good: every figure of a source comes from the same call, so no two pages can disagree.
- Good: the report can be made at any time from stored rows; nothing of it is stored.
- Good: a correction or a withdrawal changes all the figures at once.
- Bad: the rule is long, and a change to it changes the figures of projects that exist. Its tests pin those figures.
- Bad: *found*, *imported* and *identified* are three figures that differ for good reasons, and a reader must be told so.
- Bad: records with no search recorded still count, under their channel. The report says how many they are.
- Bad: a second export of the same results, with no source named, counts its records again. With the source named it does not, where the site numbers its records.
- Bad: a PMID linked to two PubMed articles of an old project now counts both.

## More Information

- Related: [Search log](../reference/search-log.md), [search module design](../superpowers/specs/2026-12-24-search-module-design.md), [report plan](../superpowers/plans/archive/2027-01-01-shipped-sweep/2026-12-28-search-report.md), [ADR 0029](./0029-duplicates-removed-by-rule.md).
