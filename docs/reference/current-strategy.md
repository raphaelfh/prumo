---
status: stable
last_reviewed: 2026-12-28
owner: '@raphaelfh'
---

# Current strategy

How a module reads the search strategy a project has saved.

## Calling it

```python
await current_strategy(db, project_id) -> CurrentStrategy | None
```

`backend/app/services/search/strategy.py`. `CurrentStrategy` is frozen:
`(query_text: str, version: int, mode: Literal["blocks", "text"], document: StrategyDocument)`.

It **checks no membership**: the caller has already passed the project's gate. It reads only
and **never commits** the caller's session.

## What comes back

- `query_text`: the PubMed query, printed from the concepts in `blocks` mode, as written in
  `text` mode.
- `version`: grows with every save, including one that leaves the query unchanged.
- `mode`: how the strategy is being written.
- `document`: the saved strategy itself, for a source that prints its own query; it takes no
  part in equality.

`None` in two cases: the project has no saved strategy, or the saved one has nothing to
search (no concept holds a term).

## Errors

503 `SERVICE_UNAVAILABLE` when the stored document was saved by a newer version of prumo.

The text **must not be logged**, put in an error message or a URL.

## The protocol's query

The strategy is edited in the Search view of the protocol page (`?tab=protocol&protocolTab=search`),
and **Save to protocol**, there under the PubMed total, writes its query and limits in the protocol
(`POST /protocol/search`, managers only).

Six places read it: the Search view, which compares it with the working strategy; the Searches section
of the protocol; **Sources**, the second view of Articles (`?tab=articles&articlesTab=sources`); the
searches list, which says of each run whether its query is still the protocol's; the Word export of the
protocol (`backend/app/services/protocol_word_service.py`, with `find_query`); and the
[search report](./search-log.md) (`backend/app/services/search/report.py`, with `report_strategy`). **Save to protocol** reads it too, to
know what it replaces (`backend/app/services/search/protocol_save.py`). No other code matches the protocol's
text by itself.

The strategy's PubMed run is started only from Sources. `frontend/lib/search/queryOnOffer.ts` says what it sends:

- the protocol holds the query (`saved`): the query and the `strategy_version` that
  `GET /search-strategy/protocol` returned;
- else, **Run the working strategy**: the working strategy's query text and its `row_version`.

The color of a concept is drawn by the page and never stored.

The protocol's search text is free text that may hold a query printed by prumo.
`backend/app/services/search/protocol_query.py` is the one place that says which. It
**checks no membership**: the caller has passed the project's gate. No query or protocol
text goes into a message or a log.

| Function | Answers |
|---|---|
| `find_query(db, project_id, text, working)` | the origin of the query in `text`, and its source |
| `read_protocol_query(db, project_id)` | what `GET /search-strategy/protocol` returns |
| `protocol_text_after(text, held, query, placement, longer)` | the text after a save, or `None` when the person must say where the query goes |
| `longer_queries(db, project_id, query)` | the frozen queries that contain `query` |
| `document_of_source(source)` | the document a query was printed from |
| `runnable(db, project_id, version, query=None)` | the strategy and query a run uses |
| `run_snapshot(db, project_id, version, ran, by_document=False)` | what a search keeps of the strategy it ran |
| `report_strategy(db, project_id)` | what the search report tells of the protocol and the strategy |

**The block rule.** A query is in the text when it stands there as whole lines exactly once
(`block_of`); a line ends with `\n`, `\r\n` or the end of the text. The line breaks at the
two ends of a query are no part of it: they are not looked for, not written in the protocol,
and two queries that differ only there are the same (`same_query`). A frozen row still keeps
its query as it was printed, and a run sends that. A text over 200,000 characters is not
searched and counts as typed. The candidates are the project's frozen rows
(`search_strategy_versions`: one per save that changes the protocol, or that saves another
strategy version than the newest row's) and the working query. One whose block lies strictly inside another's is dropped. Of the
rest, the newest frozen row wins, else the working query.

**Three origins.** `saved`: a candidate won. `typed`: the text holds none of them. `none`:
the text is blank.

**Which versions a run accepts.** `runnable` takes the stored strategy's `row_version`, or
the `strategy_version` of a frozen row, the newest of them; with `query`, only one with
that text. A frozen row keeps the text it was saved with and is not printed again. Any
other version is `StrategyChangedError` (409).

**Document versions 1 and 2.** A document with a `peer_review` is version 2; one without
is version 1 and is dumped as an older prumo reads it. A newer document still matches by
its query text, but reading it is a 503.

The review is recorded in the Search view, under **Peer review**. It keeps the query it was
about (`query_text`): after the strategy changes, the view says that the review was on an
earlier query. With no review the section is one line: its name, *None* and **Record a review**.
**Copy for review** is in the section once it is open or has a review; for who cannot record one,
it is on that line. A client that finds no `protocol_fields` key in a read of the strategy is
talking to a server that refuses version 2, and must not send it.
