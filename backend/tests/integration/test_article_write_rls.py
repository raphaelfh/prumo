"""RLS probes for the article-side write policies tightened by migration 0104.

The policies are the floor under any grant: the API's write routes require a
reviewer-capable role (manager / reviewer / consensus), and so do they. Per table
and command: a reviewer-capable role writes, a viewer and a non-member do not.

Probes run under ``SET LOCAL ROLE authenticated`` with the JWT sub in the
``request.jwt.claims`` GUC (like ``test_article_files_delete_rls.py``). The browser
holds few of these rights since 0126 (``test_browser_rights.py``), so each probe
grants the table's inside its rolled-back transaction. A refused INSERT raises 42501, a refused UPDATE/DELETE touches no
row; both read as "0 rows" here.
"""

from __future__ import annotations

import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from tests.integration.conftest import SEED
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.screening_fixtures import add_member

pytestmark = pytest.mark.asyncio

_WRITERS = ["manager", "reviewer", "consensus"]
_SQLSTATE_INSUFFICIENT_PRIVILEGE = "42501"

# (table, command) -> statement. Placeholders are filled from ``_seed``.
_STATEMENTS: dict[tuple[str, str], str] = {
    ("articles", "INSERT"): (
        "INSERT INTO public.articles (project_id, title) "
        "VALUES (CAST(:pid AS uuid), 'rls probe') RETURNING id"
    ),
    ("articles", "UPDATE"): (
        "UPDATE public.articles SET title = 'rls probe' WHERE id = CAST(:aid AS uuid) RETURNING id"
    ),
    ("article_annotations", "INSERT"): (
        "INSERT INTO public.article_annotations (article_id) "
        "VALUES (CAST(:aid AS uuid)) RETURNING id"
    ),
    ("article_annotations", "UPDATE"): (
        "UPDATE public.article_annotations SET page_number = 2 "
        "WHERE id = CAST(:ann AS uuid) RETURNING id"
    ),
    ("article_annotations", "DELETE"): (
        "DELETE FROM public.article_annotations WHERE id = CAST(:ann AS uuid) RETURNING id"
    ),
    ("article_boxes", "INSERT"): (
        "INSERT INTO public.article_boxes (article_id) VALUES (CAST(:aid AS uuid)) RETURNING id"
    ),
    ("article_boxes", "UPDATE"): (
        "UPDATE public.article_boxes SET page_number = 2 WHERE id = CAST(:box AS uuid) RETURNING id"
    ),
    ("article_boxes", "DELETE"): (
        "DELETE FROM public.article_boxes WHERE id = CAST(:box AS uuid) RETURNING id"
    ),
    ("article_highlights", "INSERT"): (
        "INSERT INTO public.article_highlights (article_id) "
        "VALUES (CAST(:aid AS uuid)) RETURNING id"
    ),
    ("article_highlights", "UPDATE"): (
        "UPDATE public.article_highlights SET page_number = 2 "
        "WHERE id = CAST(:hl AS uuid) RETURNING id"
    ),
    ("article_highlights", "DELETE"): (
        "DELETE FROM public.article_highlights WHERE id = CAST(:hl AS uuid) RETURNING id"
    ),
    ("article_author_links", "INSERT"): (
        "INSERT INTO public.article_author_links "
        "(article_id, author_id, author_order, creator_type) "
        "VALUES (CAST(:aid AS uuid), CAST(:author AS uuid), 9, 'editor') RETURNING id"
    ),
    ("article_author_links", "UPDATE"): (
        "UPDATE public.article_author_links SET author_order = 5 "
        "WHERE id = CAST(:link AS uuid) RETURNING id"
    ),
    ("article_author_links", "DELETE"): (
        "DELETE FROM public.article_author_links WHERE id = CAST(:link AS uuid) RETURNING id"
    ),
    ("article_authors", "UPDATE"): (
        "UPDATE public.article_authors SET display_name = 'rls probe' "
        "WHERE id = CAST(:author AS uuid) RETURNING id"
    ),
    ("extraction_runs", "INSERT"): (
        "INSERT INTO public.extraction_runs (project_id, article_id, template_id, created_by, "
        "version_id) SELECT project_id, CAST(:aid AS uuid), template_id, created_by, version_id "
        "FROM public.extraction_runs WHERE id = CAST(:run AS uuid) RETURNING id"
    ),
    ("extraction_runs", "UPDATE"): (
        "UPDATE public.extraction_runs SET project_id = project_id "
        "WHERE id = CAST(:run AS uuid) RETURNING id"
    ),
    ("extraction_instances", "INSERT"): (
        "INSERT INTO public.extraction_instances (project_id, template_id, entity_type_id, "
        "label, created_by) SELECT project_id, template_id, entity_type_id, 'rls probe', "
        "created_by FROM public.extraction_instances WHERE id = CAST(:inst AS uuid) RETURNING id"
    ),
    ("extraction_instances", "UPDATE"): (
        "UPDATE public.extraction_instances SET label = label "
        "WHERE id = CAST(:inst AS uuid) RETURNING id"
    ),
}
_CASES = sorted(_STATEMENTS)


async def _seed(db: AsyncSession) -> dict[str, str]:
    """One article in the primary project with a row in every probed table."""
    article = Article(project_id=SEED.primary_project, title="write rls")
    db.add(article)
    await db.flush()
    aid = str(article.id)

    async def one(sql: str, **params: str) -> str:
        return str((await db.execute(text(sql), params)).scalar_one())

    other = Article(project_id=SEED.secondary_project, title="write rls elsewhere")
    db.add(other)
    await db.flush()
    ids = {"pid": str(SEED.primary_project), "aid": aid, "other_aid": str(other.id)}
    for key, table in (
        ("ann", "article_annotations"),
        ("box", "article_boxes"),
        ("hl", "article_highlights"),
    ):
        ids[key] = await one(
            f"INSERT INTO public.{table} (article_id) VALUES (CAST(:a AS uuid)) RETURNING id",
            a=aid,
        )
    ids["author"] = await one(
        "INSERT INTO public.article_authors (normalized_name, display_name) "
        "VALUES (:n, 'Probe Author') RETURNING id",
        n=f"probe-{uuid4()}",
    )
    ids["link"] = await one(
        "INSERT INTO public.article_author_links (article_id, author_id, author_order) "
        "VALUES (CAST(:a AS uuid), CAST(:au AS uuid), 1) RETURNING id",
        a=aid,
        au=ids["author"],
    )
    run = await make_run(
        db,
        project_id=SEED.primary_project,
        article_id=SEED.primary_article,
        template_id=SEED.primary_template,
        profile_id=SEED.primary_profile,
    )
    ids["run"] = str(run.id)
    ids["inst"] = str(SEED.primary_instance)
    return ids


_PROBED = ", ".join(f"public.{table}" for table in sorted({table for table, _ in _CASES}))


async def _write_as(db: AsyncSession, user_id: UUID, sql: str, params: dict[str, str]) -> int:
    """Run ``sql`` as ``user_id``; returns rows written, 0 when refused. Rolled back."""
    await db.commit()
    try:
        await db.execute(
            text(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {_PROBED} TO authenticated")
        )
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": "authenticated"})},
        )
        await db.execute(text("SET LOCAL ROLE authenticated"))
        try:
            rows = (await db.execute(text(sql), params)).all()
        except DBAPIError as exc:
            assert getattr(exc.orig, "sqlstate", None) == _SQLSTATE_INSUFFICIENT_PRIVILEGE, exc
            return 0
        return len(rows)
    finally:
        await db.rollback()


@pytest.mark.parametrize(("table", "command"), _CASES)
@pytest.mark.parametrize("role", _WRITERS)
async def test_reviewer_capable_roles_write(
    db_session: AsyncSession, table: str, command: str, role: str
) -> None:
    ids = await _seed(db_session)
    user = await add_member(db_session, SEED.primary_project, role)
    assert await _write_as(db_session, user, _STATEMENTS[(table, command)], ids) == 1


@pytest.mark.parametrize(("table", "command"), _CASES)
async def test_viewer_writes_nothing(db_session: AsyncSession, table: str, command: str) -> None:
    ids = await _seed(db_session)
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    assert await _write_as(db_session, viewer, _STATEMENTS[(table, command)], ids) == 0


@pytest.mark.parametrize(("table", "command"), _CASES)
async def test_outsider_writes_nothing(db_session: AsyncSession, table: str, command: str) -> None:
    ids = await _seed(db_session)
    assert (
        await _write_as(db_session, SEED.outsider_profile, _STATEMENTS[(table, command)], ids) == 0
    )


@pytest.mark.parametrize("table", ["articles", "article_annotations", "extraction_runs"])
async def test_viewer_still_reads(db_session: AsyncSession, table: str) -> None:
    """SELECT policies stay member-level: tightening writes must not hide rows."""
    await _seed(db_session)
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    assert (
        await _write_as(
            db_session, viewer, f"SELECT id FROM public.{table} WHERE id IS NOT NULL LIMIT 1", {}
        )
        == 1
    )


# A reviewer of the primary project must not re-point a row to an article of a
# project they are not a reviewer of (the UPDATE's WITH CHECK).
_REPOINT = {
    "article_annotations": "UPDATE public.article_annotations SET article_id = "
    "CAST(:other_aid AS uuid) WHERE id = CAST(:ann AS uuid) RETURNING id",
    "article_boxes": "UPDATE public.article_boxes SET article_id = "
    "CAST(:other_aid AS uuid) WHERE id = CAST(:box AS uuid) RETURNING id",
    "article_highlights": "UPDATE public.article_highlights SET article_id = "
    "CAST(:other_aid AS uuid) WHERE id = CAST(:hl AS uuid) RETURNING id",
    "article_author_links": "UPDATE public.article_author_links SET article_id = "
    "CAST(:other_aid AS uuid) WHERE id = CAST(:link AS uuid) RETURNING id",
}


@pytest.mark.parametrize("table", sorted(_REPOINT))
async def test_reviewer_cannot_repoint_a_row_to_a_foreign_project_article(
    db_session: AsyncSession, table: str
) -> None:
    ids = await _seed(db_session)
    reviewer = await add_member(db_session, SEED.primary_project, "reviewer")
    assert await _write_as(db_session, reviewer, _REPOINT[table], ids) == 0
