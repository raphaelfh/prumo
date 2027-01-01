---
status: stable
last_reviewed: 2026-12-28
owner: '@raphaelfh'
---

# Search log

Where prumo keeps the searches of a review, and who counts and reads them. Why it is built this way:
[ADR 0031](../adr/0031-one-search-log.md).

## The tables

| Table | One row is |
|---|---|
| `search_runs` | one search of one source, made in prumo or elsewhere |
| `article_sync_runs` | one import; `search_run_id` names its search, and is null when none was recorded |
| `article_sync_events` | what happened to one record of an import; `source_record_id` is its id in the source |

`article_sync_runs.source` is the **channel**, how the records came in (`pubmed`, `ris`, `zotero`, `clinicaltrials`).
`search_runs.source` is **where they were searched**: `pubmed`, `embase`, `central`, `scopus`, `wos`, `lilacs`, `ictrp`,
`clinicaltrials`, or `other` with a `source_label`. `kind` is `database` or `register`.

Members read `search_runs`; only the backend writes it.

## What a search keeps

- the source, its platform and the date (`searched_on`);
- the query as it was run (`query_text`) and where that text comes from (`query_origin`);
- what the source reported (`reported_count`), and why its records were not imported, when somebody said so;
- its limits: in `strategy_snapshot` for a search that ran the strategy, else in `limits_note`. A ClinicalTrials.gov run
  in prumo sent none: the limits in its snapshot are the strategy's, and the report says `not_sent`;
- what the source answered (`source_detail`): how PubMed read the query and what it left out;
- every correction (`corrections`), and who withdrew it and when. A search is not deleted by its team.

The snapshot is what that search ran. Today's strategy never answers for an earlier search.

## Three figures

| Word | Means | From |
|---|---|---|
| found | what the source reported for one search | `reported_count` |
| imported | the records of one search that came in, also those the project already had | `list_searches` |
| identified | the records of one source, as PRISMA counts them | `identified_by_source` |

They are shown side by side, and never compared or added to each other.

The report also says whether an import is complete. For a search run in prumo that is read from the ids it found, for a
file from its last import, and for records from Zotero or a list of PMIDs from what each run received and answered
(`backend/app/services/search/unfiled_imports.py`).

A worker can be given the same import twice. A list of PMIDs goes on where it was, so its events are what it answered. A
Zotero import begins again and writes its events again: how far it came is read from the run's counters, which are those
of the last delivery, and never from the number of events. One record with several events came in if any of them found it.

A run says in `failure_summary` what its counters cannot:

| Key | Means |
|---|---|
| `error_code` `ZOTERO_PAGE_FAILED` or `IMPORT_TIME_LIMIT`, `truncated_at` | it was cut short: not complete |
| `changed_while_read` | the collection's total changed between two pages, so an item can have been missed: not complete |
| `retry_of` | it brought the failed items of that run and did not read the collection: it completes no other run |
| `repeated` | how many entries of its list of ids were repeats |

A Zotero run stores what it did not read before its first item, and a task that is given up keeps it. A later whole import
of the same channel and collection completes one that stopped; a list of PMIDs only with no fewer records (repeats left out).

## Who counts

```python
await identified_by_source(db, project_id) -> list[PrismaSourceCount]
```

`backend/app/services/search/identified.py`. One statement; it checks **no membership** and stores nothing. PubMed
comes first, and the counts add up to `identified_total`. No other code derives these figures.

`unsearched_count` is the part of `count` that no live logged search of that source found: the records with no search
recorded. In the diagram, once a search is logged, RIS and Zotero records without one are the line "Source not recorded", before the groups and
outside the databases. The copies that a RIS file with no source left out count there too (ADR 0031, the counting rule). `first_unsearched_import` and `last_unsearched_import` are the import dates of the articles among them.

## Who reads it

| Reader | Through |
|---|---|
| Reporting > Counts, Reporting > Diagram | `backend/app/services/prisma_service.py` |
| Reporting > Methods | `backend/app/services/reporting_methods_service.py`, from the same counts |
| Reporting > Search report | `backend/app/services/search/report.py` |

## The report's route

`GET /api/v1/projects/{project_id}/reporting/search`, for every member (403 for anybody else), 60 a minute. It reads
only, and answers the same to a viewer and to a manager. `search_report` puts together `identified_by_source`,
`list_searches`, `unfiled_imports`, `report_strategy` ([Current strategy](./current-strategy.md)) and the use of AI, with the limits that
each search kept. The page makes the text, and copies it as text or Markdown.

It does not send:

- withdrawn searches;
- who ran, corrected or withdrew a search, who asked the AI, or who decided on a term. The one name is that of the
  peer reviewer, which the team wrote for the report;
- the terms that the AI offered, or when it was asked: only the model, whether the question went with the request, and
  how many terms were offered, accepted, dismissed or not decided;
- a key, a connection or a number of tokens.

Query text, protocol text and names **must not be logged**, put in an error message or a URL.
