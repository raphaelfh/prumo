---
status: stable
last_reviewed: 2026-12-26
owner: '@raphaelfh'
---

# Current strategy

How a module reads the search strategy a project has saved.

## Calling it

```python
await current_strategy(db, project_id) -> CurrentStrategy | None
```

`backend/app/services/search/strategy.py`. `CurrentStrategy` is frozen:
`(query_text: str, version: int, mode: Literal["blocks", "text"], document: StrategyDocument | None = None)`.

It **checks no membership**: the caller has already passed the project's gate. It reads only
and **never commits** the caller's session.

## What comes back

- `query_text`: the PubMed query, printed from the concepts in `blocks` mode, as written in
  `text` mode.
- `version`: grows with every save, including one that leaves the query unchanged.
- `mode`: how the strategy is being written.
- `document`: the saved strategy itself, for a source that prints its own query; it takes no
  part in equality. `current_strategy` always fills it; it is `None` only on a
  `CurrentStrategy` that other code built without one.

`None` in two cases: the project has no saved strategy, or the saved one has nothing to
search (no concept holds a term).

## Errors

503 `SERVICE_UNAVAILABLE` when the stored document was saved by a newer version of prumo.

The text **must not be logged**, put in an error message or a URL.
