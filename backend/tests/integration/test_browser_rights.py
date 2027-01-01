"""What a signed-in browser may do in ``public``, and nothing else (migration 0126).

``authenticated`` is the role PostgREST gives a browser. The API is the door for every write
that has a rule a row policy cannot state, and for every answer, ruling and published value.
The list below is the whole set of write rights that remain, each with its reason: a new one
needs a line here, and a right nobody uses any more loses its line and its grant together.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers.rls_attempt import attempt

pytestmark = pytest.mark.asyncio

_FORM = frozenset(
    [
        "project_id",  # sent with every save; only the unchanged value is taken (0127)
        "title",
        "abstract",
        "authors",
        "publication_year",
        "publication_month",
        "publication_day",
        "journal_title",
        "journal_issn",
        "journal_eissn",
        "journal_publisher",
        "volume",
        "issue",
        "pages",
        "doi",
        "pmid",
        "pmcid",
        "arxiv_id",
        "pii",
        "keywords",
        "mesh_terms",
        "url_landing",
        "url_pdf",
        "language",
        "article_type",
        "publication_status",
        "study_design",
        "conflicts_of_interest",
        "data_availability",
        "open_access",
        "license",
    ]
)
_ORIGIN = frozenset({"ingestion_source", "source_lineage", "sync_state"})

# (table, right) -> why the browser holds it.
_TABLE_WRITES = {
    ("article_files", "DELETE"): "a reviewer removes a file of an article (articlesService)",
    ("extraction_instances", "DELETE"): (
        "a page opened before 0126 removes an entry here, managers only by policy; "
        "the API does it now, so the next release drops this line and the grant"
    ),
}
# (table, right) -> (columns, why).
_COLUMN_WRITES = {
    ("articles", "INSERT"): (_FORM | _ORIGIN, "a reviewer adds an article with the form"),
    ("articles", "UPDATE"): (_FORM, "a reviewer saves the article form"),
    ("profiles", "UPDATE"): ({"full_name", "avatar_url"}, "a person edits their own profile"),
    ("zotero_integrations", "UPDATE"): ({"is_active"}, "a person turns their own Zotero off"),
}
# Read through the API only: it decides what each person may see of a colleague's work.
_API_READS = (
    "extraction_consensus_decisions",
    "extraction_evidence",
    "extraction_proposal_records",
    "extraction_published_states",
    "extraction_reviewer_decisions",
    "extraction_reviewer_ready",
    "extraction_reviewer_states",
    "extraction_runs",
)


async def test_the_browser_writes_only_the_listed_tables(db_session: AsyncSession) -> None:
    rows = await db_session.execute(
        text(
            "SELECT c.relname, p.priv FROM pg_class c "
            "CROSS JOIN unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) AS p(priv) "
            "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f') "
            "AND has_table_privilege('authenticated', c.oid, p.priv)"
        )
    )
    assert {(r[0], r[1]) for r in rows} == set(_TABLE_WRITES)


async def test_the_browser_writes_only_the_listed_columns(db_session: AsyncSession) -> None:
    rows = await db_session.execute(
        text(
            "SELECT c.relname, p.priv, array_agg(a.attname::text) FROM pg_class c "
            "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped "
            "CROSS JOIN unnest(ARRAY['INSERT','UPDATE']) AS p(priv) "
            "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f') "
            "AND has_column_privilege('authenticated', c.oid, a.attnum, p.priv) "
            "GROUP BY 1, 2"
        )
    )
    assert {(r[0], r[1]): set(r[2]) for r in rows} == {
        key: set(columns) for key, (columns, _why) in _COLUMN_WRITES.items()
    }


@pytest.mark.parametrize("table", _API_READS)
async def test_the_work_on_a_form_is_read_through_the_api(
    db_session: AsyncSession, table: str
) -> None:
    for person in (SEED.primary_profile, SEED.reviewer_profile):
        outcome = await attempt(
            db_session,
            user_id=person,
            sql=f"SELECT count(*) FROM public.{table}",  # noqa: S608 - fixed names above
        )
        assert outcome.error is not None and "permission denied" in outcome.error


_ARTICLE = {"pid": str(SEED.primary_project), "aid": str(SEED.primary_article)}


@pytest.mark.parametrize(
    ("sql", "params"),
    [
        pytest.param(
            "INSERT INTO public.articles (project_id, title, doi, open_access, ingestion_source, "
            "source_lineage, sync_state) VALUES (:pid, 'Added by hand', '10.1/x', true, "
            "'MANUAL', 'manual', 'active')",
            _ARTICLE,
            id="add-an-article",
        ),
        pytest.param(
            "UPDATE public.articles SET project_id = :pid, title = 'Saved', abstract = 'Text' "
            "WHERE id = :aid",
            _ARTICLE,
            id="save-an-article",
        ),
        pytest.param(
            "UPDATE public.profiles SET full_name = 'A name', avatar_url = NULL WHERE id = :uid",
            {"uid": str(SEED.reviewer_profile)},
            id="save-a-profile",
        ),
    ],
)
async def test_what_the_pages_save_still_saves(
    db_session: AsyncSession, sql: str, params: dict[str, Any]
) -> None:
    outcome = await attempt(db_session, user_id=SEED.reviewer_profile, sql=sql, params=params)
    assert outcome == (1, None)


@pytest.mark.parametrize(
    ("sql", "params"),
    [
        pytest.param(
            "UPDATE public.profiles SET email = 'other@example.com' WHERE id = :uid",
            {"uid": str(SEED.reviewer_profile)},
            id="profile-email",
        ),
        pytest.param(
            "UPDATE public.articles SET sync_state = 'active' WHERE id = :aid",
            {"aid": str(SEED.primary_article)},
            id="article-origin",
        ),
        pytest.param(
            "UPDATE public.extraction_runs SET stage = 'finalized' WHERE id = :id",
            {"id": str(uuid.uuid4())},
            id="run-stage",
        ),
        pytest.param(
            "DELETE FROM public.articles WHERE id = :aid",
            {"aid": str(SEED.primary_article)},
            id="article-delete",
        ),
    ],
)
async def test_everything_else_is_refused_by_the_missing_right(
    db_session: AsyncSession, sql: str, params: dict[str, Any]
) -> None:
    outcome = await attempt(db_session, user_id=SEED.primary_profile, sql=sql, params=params)
    assert outcome.error is not None and "permission denied" in outcome.error
