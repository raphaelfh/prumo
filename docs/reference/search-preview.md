---
status: stable
last_reviewed: 2026-12-24
owner: '@raphaelfh'
---

# Search preview

How a module counts a query in its sources without saving anything.

## Calling it

```python
await preview_search(
    db, query, sources, limit, *, project_id, user_id, open_client=web_pubmed_client
) -> list[SourcePreview]
```

`backend/app/services/search/preview.py`. It takes the person and **checks the reviewer
role itself**, and spends that person's quota of 30 checks a minute.

## What it does to the caller's session

It is read-only and **never commits, flushes or rolls back the caller's session**:

- the role is read in a session of its own, so a membership the caller has not committed
  is not seen;
- the quota is not in the database;
- a transaction the caller has open stays open while PubMed answers, so call it with none
  open. The call to PubMed ends within 30 s, with its retries and the wait for its turn;
  after that the source is `failed`.

## What comes back

One entry per source in the order asked, never a sum, because one record can be in several
sources. A source asked twice is answered once.

- `status`: `ok`, `failed` (the source did not answer) or `not_available` (prumo cannot
  query it). Only `pubmed` answers today.
- `limit`, 0 to 100, bounds `record_ids` only; `count` is the source's own.
- `warnings` are prumo's own, told without asking the source.

## Errors

Raised: 404 (not a member, or no such project), 403 (no reviewer role), 429 (quota, with
`retry_after`), 503 (`NCBI_EMAIL` unset); `ValueError` for a `limit` out of range. A source
that does not answer is told in its own entry, and nothing is raised.

The text is sent to PubMed and **must not be logged**, put in an error message or a URL.
