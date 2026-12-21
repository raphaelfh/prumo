"""RLS probes for ``article_files`` DELETE and the matching storage-object DELETE.

The browser deletes an article file straight through the Supabase client, so the
policy is the only gate: the API's attach and re-parse routes require a
reviewer-capable role (manager / reviewer / consensus), and a read-only viewer
used to slip past because the row policy only asked for membership. Migration
0103 raises both the row policy and the storage-object policy (which consults
the row) to ``is_project_reviewer``.

Probes run under ``SET LOCAL ROLE authenticated`` with the JWT sub in the
``request.jwt.claims`` GUC, like ``test_config_read_rls.py``; ``authenticated``
already holds DELETE on the table, so no grant is touched.
"""

from __future__ import annotations

import json
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article, ArticleFile
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import add_member

pytestmark = pytest.mark.asyncio


async def _seed_file(db: AsyncSession) -> tuple[UUID, str]:
    article = Article(project_id=SEED.primary_project, title="delete rls")
    db.add(article)
    await db.flush()
    key = f"{SEED.primary_project}/{article.id}/delete-rls.pdf"
    row = ArticleFile(
        project_id=SEED.primary_project,
        article_id=article.id,
        file_type="PDF",
        storage_key=key,
    )
    db.add(row)
    await db.flush()
    await db.execute(
        text(
            "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('articles', :key, NULL)"
        ),
        {"key": key},
    )
    return row.id, key


async def _delete_as(
    db: AsyncSession, user_id: UUID, file_id: UUID, key: str
) -> tuple[int, int, int]:
    """Row DELETE then storage DELETE as ``user_id``; returns (rows deleted,
    rows left, objects deleted), measured as the owner, then rolled back."""
    await db.commit()
    try:
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": "authenticated"})},
        )
        # Storage's protect_delete trigger refuses SQL deletes unless this GUC is
        # set; the Storage API sets it itself after the RLS check, so the policy
        # is what is under test here.
        await db.execute(text("SELECT set_config('storage.allow_delete_query', 'true', true)"))
        await db.execute(text("SET LOCAL ROLE authenticated"))
        # Storage first, as the browser does: its policy consults the live row.
        objects = (
            await db.execute(
                text(
                    "DELETE FROM storage.objects WHERE bucket_id = 'articles' "
                    "AND name = :key RETURNING 1"
                ),
                {"key": key},
            )
        ).all()
        rows = (
            await db.execute(
                text("DELETE FROM public.article_files WHERE id = :id RETURNING id"),
                {"id": str(file_id)},
            )
        ).all()
        await db.execute(text("RESET ROLE"))
        left = (
            await db.execute(
                text("SELECT count(*) FROM public.article_files WHERE id = :id"),
                {"id": str(file_id)},
            )
        ).scalar_one()
        return len(rows), left, len(objects)
    finally:
        await db.rollback()


@pytest.mark.parametrize("role", ["manager", "reviewer", "consensus"])
async def test_reviewer_capable_roles_delete_row_and_object(
    db_session: AsyncSession, role: str
) -> None:
    file_id, key = await _seed_file(db_session)
    user = await add_member(db_session, SEED.primary_project, role)
    assert await _delete_as(db_session, user, file_id, key) == (1, 0, 1)


async def test_viewer_deletes_nothing(db_session: AsyncSession) -> None:
    file_id, key = await _seed_file(db_session)
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    assert await _delete_as(db_session, viewer, file_id, key) == (0, 1, 0)


async def test_outsider_deletes_nothing(db_session: AsyncSession) -> None:
    file_id, key = await _seed_file(db_session)
    assert await _delete_as(db_session, SEED.outsider_profile, file_id, key) == (0, 1, 0)
