---
status: stable
last_reviewed: 2026-12-27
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

## Records

`POST /api/v1/projects/{project_id}/searches/pubmed/records` reads ten records of a query,
through `read_records` in `backend/app/services/search/records.py`. The body is
`{query_text, order, page}`; the answer is `{count, records, not_shown}`. `not_shown` counts
the records of the page left out: a book, or a record that cannot be read.

- `best`: PubMed's relevance. **`best` stores nothing.**
  A page that PubMed lists short is shown as it is; one with no record, while the count says
  that there are more, is a 502.
- `random`: one fixed order for each query, the ids sorted by `sha256(query + NUL + pmid)`.
  The same query and page give the same ten while PubMed finds the same records, and no
  record comes twice. The ids are kept for one hour, compressed, under a digest of the query.

`page`, 0 to 99, cuts the order in tens. One request spends one unit of the person's quota
of 20 a minute, and both calls to PubMed together end within 40 s.

| Status | Code | When |
|---|---|---|
| 200 | | also past the end: `records: []`, `not_shown: 0` |
| 403 / 404 | | no reviewer role / not a member, or no such project |
| 422 | `RANDOM_TOO_LARGE` | `random` above 9,999 records; `details {count, limit: 9999}` |
| 422 | `VALIDATION_ERROR` | a blank query, one over 50,000 characters or with NUL, `page` outside 0 to 99, an unknown `order` or key |
| 429 | `RATE_LIMIT_EXCEEDED` | the quota is spent |
| 502 | `EXTERNAL_SERVICE_ERROR` | PubMed did not answer, 40 s passed, its answer was not a set of articles, or it did not list the records it counts |
| 503 | `NCBI_EMAIL_NOT_CONFIGURED` | `NCBI_EMAIL` unset; nothing asked, no unit spent |
