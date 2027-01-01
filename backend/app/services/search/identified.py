"""Records identified, by the search that found them.

The one implementation of the counting rule: the PRISMA diagram, the Methods
paragraph and screening read it, and nothing derives these figures again. It
is one statement, never a query per article, and stores nothing.

Every project article counts once, under its *origin* source. A source adds one
record more for each further record its live searches found: an article another
source also holds is a duplicate PRISMA must show. So the total is never below
the number of project articles.

A search's record id is *strong* when the source gave it, and *weak* when it is
missing or made here (``fp:`` a fingerprint of the row, ``zotero:`` an item key):
a strong id names one record of its source, while a weak one only tells apart
the rows of one import.

PRISMA 2020 counts every record found, and asks for the number of each source
only where that is feasible. So a file whose source nobody named counts its
copies too, under ``ris``. Each such file is a source of its own (the same file
again is not), since its ids cannot be compared with those of another. A Zotero
import without a search counts only its articles: it matches by item key alone,
so it leaves out no copy of a record from elsewhere.

A record is *unsearched* when no live logged search of the source it counts
under found it, whatever the order of the imports.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.prisma import PrismaSourceCount, RecordSource
from app.schemas.search_run import UnnamedFileRead

#: The statuses of an event that found a record.
FOUND_STATUSES = (
    "inserted",
    "updated",
    "unchanged",
    "duplicate_in_request",
    "success",
    "reactivated",
    "skipped",
)
#: The statuses that alone prove a found record. A repeat in one import proves nothing: the
#: record's first event in the run has its real status, ``not_found`` or ``failed`` included.
PROOF_STATUSES = tuple(status for status in FOUND_STATUSES if status != "duplicate_in_request")

# ``src`` and ``lbl`` name a source together: ``lbl`` is the lower-cased label of an
# ``other`` search, the file of a ``ris`` import without a search (they are one group
# at the end), and '' for everything else. ``n`` is the order of events.
#
# No two sets of the project's size are joined: articles and events are stacked
# and read by window per article. Just after a large import the planner still
# expects a handful of rows, and a join between such sets becomes a nested loop
# that does not finish.
_ORIGIN = f"""
WITH searches AS (
    SELECT id, source AS src, CASE WHEN source = 'other' THEN lower(source_label) ELSE '' END AS lbl,
           source_label, kind, searched_on, created_at, withdrawn_at IS NULL AS live
    FROM public.search_runs
    WHERE project_id = :project_id
),
runs AS (
    SELECT r.id, r.source AS chan, s.id IS NOT NULL AS logged, coalesce(s.live, true) AS live,
           r.file_sha256, r.file_name, r.started_at,
           coalesce(s.src, r.source) AS src,
           CASE WHEN s.id IS NULL AND r.source = 'ris'
                THEN dense_rank() OVER (ORDER BY coalesce(r.file_sha256, r.id::text))::text
                ELSE coalesce(s.lbl, '') END AS lbl
    FROM public.article_sync_runs r
    LEFT JOIN searches s ON s.id = r.search_run_id
    WHERE r.project_id = :project_id AND (r.source IN ('pubmed', 'ris') OR s.id IS NOT NULL)
),
-- One row per project article (``chan`` set) and one per event that found a record.
stacked AS (
    SELECT id AS article_id, lower(coalesce(ingestion_source, 'manual')) AS chan, created_at,
           NULL AS run_id, NULL AS run_chan, NULL AS logged, NULL AS live, NULL AS src,
           NULL AS lbl, NULL AS status, NULL AS processed_at, NULL AS rid, NULL AS n
    FROM public.articles
    WHERE project_id = :project_id
    UNION ALL
    SELECT e.article_id, NULL, NULL, r.id, r.chan, r.logged, r.live, r.src, r.lbl, e.status,
           e.processed_at,
           -- A worker older than ``source_record_id`` left a Zotero item's key alone; the id is
           -- the one ``zotero_import_service._record_id`` writes.
           coalesce(e.source_record_id, e.event_payload ->> 'pmid',
                    'zotero:' || nullif(e.zotero_item_key, '')),
           row_number() OVER (ORDER BY e.processed_at, e.id)
    FROM runs r
    JOIN public.article_sync_events e ON e.sync_run_id = r.id
    WHERE e.article_id IS NOT NULL
      AND e.status IN {FOUND_STATUSES}
),
-- ``art_chan`` stays null for an article that is not in the project now.
found AS (
    SELECT *, max(chan) OVER (PARTITION BY article_id) AS art_chan FROM stacked
),
-- ``own_n`` is the event that names the origin: the article's own channel first; failing that,
-- and only when a withdrawn search created the article, the first import that still holds it. An
-- article older than the events of its file has the first file without a search that holds it.
owned AS (
    SELECT *, coalesce(
        min(n) FILTER (WHERE live AND art_chan IN ('pubmed', 'zotero', 'clinicaltrials')
                             AND run_chan = art_chan) OVER article,
        min(n) FILTER (WHERE live AND art_chan = 'ris' AND run_chan = 'ris'
                             AND status = 'inserted') OVER article,
        CASE WHEN bool_or(NOT live AND status IN ('inserted', 'success')) OVER article
             THEN min(n) FILTER (WHERE live) OVER article END,
        min(n) FILTER (WHERE NOT logged AND art_chan = 'ris' AND run_chan = 'ris') OVER article
    ) AS own_n
    FROM found
    WHERE art_chan IS NOT NULL
    WINDOW article AS (PARTITION BY article_id)
),
-- The source that event names, on every row of the article.
sourced AS (
    SELECT *, max(src) FILTER (WHERE n = own_n) OVER article AS own_src,
           max(lbl) FILTER (WHERE n = own_n) OVER article AS own_lbl
    FROM owned
    WINDOW article AS (PARTITION BY article_id)
),
origin AS (
    SELECT article_id, max(art_chan) AS chan,
           coalesce(max(own_src), max(art_chan)) AS src, coalesce(max(own_lbl), '') AS lbl,
           max(created_at) AS created_at,
           coalesce(bool_or(live AND logged AND src = coalesce(own_src, art_chan)
                            AND lbl = coalesce(own_lbl, '')), false) AS searched
    FROM sourced
    GROUP BY article_id
)
"""

# Every record identified, by the source it counts under and the file of a ``ris`` import without
# a search.
_PARTS = f"""
{_ORIGIN},
-- The distinct ids each live run holds for an article. ``rid`` is null when it gave none, and so
-- is ``weak`` then: neither ``weak`` nor ``NOT weak`` holds, so a match without an id is no record.
held AS (
    SELECT article_id, art_chan, own_n, src, lbl, run_id, rid, min(n) AS n,
           bool_or(n = own_n) AS owns, bool_or(logged) AS logged,
           rid LIKE 'fp:%' OR rid LIKE 'zotero:%' AS weak
    FROM owned
    WHERE live
    GROUP BY article_id, art_chan, own_n, src, lbl, run_id, rid
),
-- With no event that names the origin, the article's first strong id in its own channel is its
-- origin's id: only ``pubmed`` and ``clinicaltrials`` are both a channel and a source.
placed AS (
    SELECT *,
           CASE WHEN own_n IS NULL THEN src = art_chan AND lbl = ''
                ELSE bool_or(owns) OVER in_source END AS is_origin,
           min(n) FILTER (WHERE NOT weak) OVER in_source AS first_strong,
           count(rid) OVER in_run AS run_ids,
           min(n) FILTER (WHERE rid IS NOT NULL) OVER in_run AS run_first
    FROM held
    WINDOW in_source AS (PARTITION BY article_id, src, lbl),
           in_run AS (PARTITION BY article_id, src, lbl, run_id)
),
ranked AS (
    SELECT *, first_value(run_id) OVER (
        PARTITION BY article_id, src, lbl ORDER BY run_ids DESC, run_first
    ) AS fullest_run
    FROM placed
),
parts AS (
    SELECT src, lbl, count(*) AS records, min(created_at) AS first_at, max(created_at) AS last_at,
           count(*) FILTER (WHERE NOT searched) AS unsearched,
           min(created_at) FILTER (WHERE NOT searched) AS first_unsearched_at,
           max(created_at) FILTER (WHERE NOT searched) AS last_unsearched_at
    FROM origin
    GROUP BY src, lbl
    UNION ALL
    -- Distinct ids no article has for its origin: the strong ones, and the fullest run's
    -- where a source holds the article by weak ids only.
    SELECT src, lbl, count(*), NULL, NULL, count(*) FILTER (WHERE NOT logged), NULL, NULL
    FROM (
        SELECT src, lbl, bool_or(logged) AS logged
        FROM ranked
        WHERE NOT weak OR (weak AND first_strong IS NULL AND run_id = fullest_run)
        GROUP BY src, lbl, rid
        HAVING NOT bool_or(is_origin AND CASE WHEN weak THEN n = run_first
                                              ELSE n = first_strong END)
    ) further
    GROUP BY src, lbl
    UNION ALL
    -- Rows of one run that shared an article, beyond the strong ids already counted.
    SELECT src, lbl, sum(more), NULL, NULL, sum(more) FILTER (WHERE NOT logged), NULL, NULL
    FROM (
        SELECT src, lbl, bool_or(logged) AS logged,
               greatest(0, max(run_ids) - count(DISTINCT rid) FILTER (WHERE NOT weak)) AS more
        FROM ranked
        WHERE first_strong IS NOT NULL
        GROUP BY article_id, src, lbl
    ) mixed
    GROUP BY src, lbl
    UNION ALL
    -- Dates only: a run without a search never lends its own.
    SELECT src, lbl, 0, min(processed_at), max(processed_at), 0, NULL, NULL
    FROM owned
    WHERE live AND logged
    GROUP BY src, lbl
)
"""

_IDENTIFIED = text(f"""
{_PARTS},
-- Only a search that found a record lends its date, label and kind: one whose import was not
-- queued, or whose events all failed or found nothing, says nothing of the records.
searched AS (
    SELECT src, lbl, min(searched_on) AS first_on, max(searched_on) AS last_on,
           (array_agg(source_label ORDER BY searched_on DESC, created_at DESC, id DESC))[1] AS label,
           (array_agg(kind ORDER BY searched_on DESC, created_at DESC, id DESC))[1] AS kind
    FROM searches
    WHERE live AND EXISTS (
        SELECT 1
        FROM public.article_sync_runs r
        JOIN public.article_sync_events e ON e.sync_run_id = r.id
        WHERE r.project_id = :project_id AND r.search_run_id = searches.id
          AND e.status IN {PROOF_STATUSES}
    )
    GROUP BY src, lbl
)
SELECT p.src AS source, p.count, s.label, s.kind, s.first_on AS first_searched_on,
       s.last_on AS last_searched_on, p.first_imported, p.last_imported, p.unsearched_count,
       p.first_unsearched_import, p.last_unsearched_import
FROM (
    SELECT src, CASE WHEN src = 'ris' THEN '' ELSE lbl END AS lbl,
           CAST(sum(records) AS bigint) AS count, min(first_at) AS first_imported,
           max(last_at) AS last_imported, CAST(sum(unsearched) AS bigint) AS unsearched_count,
           min(first_unsearched_at) AS first_unsearched_import,
           max(last_unsearched_at) AS last_unsearched_import
    FROM parts
    GROUP BY 1, 2
    HAVING sum(records) > 0
) p
LEFT JOIN searched s ON s.src = p.src AND s.lbl = p.lbl
ORDER BY p.src <> 'pubmed', p.src, p.lbl
""")

# The unsearched records, by file where one file brought them: the row without a name has the
# total, so that the files and the rest always add up to what the counts print. An article added
# by hand comes from no search.
_UNNAMED = text(f"""
{_PARTS},
-- A file without a search is its label in ``parts``. The articles that only a withdrawn search
-- brought have no origin: each goes to the first such file that held it.
by_file AS (
    SELECT r.file_sha256, p.unsearched AS records
    FROM (SELECT lbl, sum(unsearched) AS unsearched FROM parts WHERE src = 'ris' GROUP BY lbl) p
    JOIN (SELECT DISTINCT lbl, file_sha256 FROM runs WHERE chan = 'ris' AND NOT logged) r
      ON r.lbl = p.lbl
    UNION ALL
    SELECT r.file_sha256, w.records
    FROM (
        SELECT run_id, count(*) AS records
        FROM (
            SELECT (array_agg(run_id ORDER BY n)
                    FILTER (WHERE NOT live AND run_chan = 'ris'))[1] AS run_id
            FROM sourced
            WHERE own_n IS NULL AND art_chan = 'ris'
            GROUP BY article_id
        ) held_by
        GROUP BY run_id
    ) w
    JOIN runs r ON r.id = w.run_id
),
files AS (
    SELECT file_sha256, min(started_at) AS first_import, max(started_at) AS last_import,
           (array_agg(file_name ORDER BY started_at DESC, id) FILTER (WHERE file_name IS NOT NULL))[1]
               AS file_name
    FROM runs
    WHERE file_sha256 IS NOT NULL
    GROUP BY file_sha256
)
SELECT NULL AS file_name, CAST(coalesce(sum(unsearched), 0) AS bigint) AS records,
       NULL AS first_import, NULL AS last_import
FROM parts
WHERE src <> 'manual'
UNION ALL
SELECT f.file_name, CAST(b.records AS bigint), f.first_import, f.last_import
FROM (SELECT file_sha256, sum(records) AS records FROM by_file GROUP BY file_sha256) b
JOIN files f ON f.file_sha256 = b.file_sha256
WHERE b.records > 0
ORDER BY first_import NULLS FIRST, file_name
""")

_NAMED = text(f"""
{_ORIGIN}
SELECT o.src AS source, s.label, o.article_ids
FROM (
    SELECT src, lbl, array_agg(article_id) AS article_ids
    FROM origin
    WHERE src <> chan
    GROUP BY src, lbl
) o
LEFT JOIN (
    SELECT src, lbl,
           (array_agg(source_label ORDER BY searched_on DESC, created_at DESC, id DESC))[1] AS label
    FROM searches
    WHERE live
    GROUP BY src, lbl
) s ON s.src = o.src AND s.lbl = o.lbl
ORDER BY o.src, o.lbl
""")


async def identified_by_source(db: AsyncSession, project_id: UUID) -> list[PrismaSourceCount]:
    """Records identified per source, PubMed first; the counts sum to ``identified_total``."""
    rows = (await db.execute(_IDENTIFIED, {"project_id": project_id})).mappings()
    return [PrismaSourceCount.model_validate(dict(row)) for row in rows]


async def unsearched_imports(
    db: AsyncSession, project_id: UUID
) -> tuple[list[UnnamedFileRead], int]:
    """The files that brought records no live search found, in the order they came, and the
    number of such records that no file is known for. Together they are the report's gap."""
    total, *files = (await db.execute(_UNNAMED, {"project_id": project_id})).mappings()
    read = [UnnamedFileRead.model_validate(dict(row)) for row in files]
    return read, total["records"] - sum(file.records for file in read)


async def named_sources(db: AsyncSession, project_id: UUID) -> list[RecordSource]:
    """The articles that count under a source their way in does not tell, by that source.

    An article in none of them counts under its ``ingestion_source``.
    """
    rows = (await db.execute(_NAMED, {"project_id": project_id})).mappings()
    return [RecordSource.model_validate(dict(row)) for row in rows]
