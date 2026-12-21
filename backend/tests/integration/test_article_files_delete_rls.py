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
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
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


# --- storage INSERT / UPDATE ------------------------------------------------
# Same gate for the other two writes: the browser uploads straight to storage, so
# a viewer must not add or overwrite bytes, and no one outside the project may
# plant an object under its key prefix. INSERT is keyed on the first path segment
# (always the project uuid: every client writer builds the key with
# generateStorageKey(projectId, ...), every server writer uses the service role).

_WRITERS = ["manager", "reviewer", "consensus"]
_SQLSTATE_INSUFFICIENT_PRIVILEGE = "42501"


async def _insert_object_as(db: AsyncSession, user_id: UUID, name: str) -> tuple[str, int]:
    """INSERT one object as ``user_id``; returns (outcome, rows stored), where
    outcome is "ok" or the SQLSTATE the statement failed with. Rolled back."""
    await db.commit()
    outcome = "ok"
    try:
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": "authenticated"})},
        )
        await db.execute(text("SET LOCAL ROLE authenticated"))
        try:
            await db.execute(
                text("INSERT INTO storage.objects (bucket_id, name) VALUES ('articles', :n)"),
                {"n": name},
            )
        except DBAPIError as exc:
            outcome = str(getattr(exc.orig, "sqlstate", None) or exc.orig)
            await db.rollback()
            return outcome, 0
        await db.execute(text("RESET ROLE"))
        stored = (
            await db.execute(
                text(
                    "SELECT count(*) FROM storage.objects WHERE bucket_id = 'articles' AND name = :n"
                ),
                {"n": name},
            )
        ).scalar_one()
        return outcome, stored
    finally:
        await db.rollback()


async def _update_object_as(db: AsyncSession, user_id: UUID, key: str) -> int:
    """UPDATE the object's row as ``user_id``; returns the rows it touched."""
    await db.commit()
    try:
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": "authenticated"})},
        )
        await db.execute(text("SET LOCAL ROLE authenticated"))
        rows = (
            await db.execute(
                text(
                    "UPDATE storage.objects SET metadata = '{\"k\": 1}'::jsonb "
                    "WHERE bucket_id = 'articles' AND name = :key RETURNING 1"
                ),
                {"key": key},
            )
        ).all()
        return len(rows)
    finally:
        await db.rollback()


def _new_key(project: UUID) -> str:
    return f"{project}/{uuid4()}/new.pdf"


@pytest.mark.parametrize("role", _WRITERS)
async def test_reviewer_capable_roles_insert_under_project_prefix(
    db_session: AsyncSession, role: str
) -> None:
    user = await add_member(db_session, SEED.primary_project, role)
    key = _new_key(SEED.primary_project)
    assert await _insert_object_as(db_session, user, key) == ("ok", 1)


async def test_viewer_cannot_insert_under_project_prefix(db_session: AsyncSession) -> None:
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    key = _new_key(SEED.primary_project)
    assert await _insert_object_as(db_session, viewer, key) == (
        _SQLSTATE_INSUFFICIENT_PRIVILEGE,
        0,
    )


async def test_outsider_cannot_insert_under_project_prefix(db_session: AsyncSession) -> None:
    key = _new_key(SEED.primary_project)
    assert await _insert_object_as(db_session, SEED.outsider_profile, key) == (
        _SQLSTATE_INSUFFICIENT_PRIVILEGE,
        0,
    )


async def test_reviewer_cannot_insert_under_another_projects_prefix(
    db_session: AsyncSession,
) -> None:
    reviewer = await add_member(db_session, SEED.primary_project, "reviewer")
    key = _new_key(SEED.secondary_project)
    assert await _insert_object_as(db_session, reviewer, key) == (
        _SQLSTATE_INSUFFICIENT_PRIVILEGE,
        0,
    )


@pytest.mark.parametrize(
    "name",
    ["not-a-uuid/x/y.pdf", "exports/some-user/job.zip", "", "x", f"{uuid4()}"[:35] + "/a/b.pdf"],
)
async def test_malformed_first_segment_is_refused_by_policy_not_by_a_cast_error(
    db_session: AsyncSession, name: str
) -> None:
    reviewer = await add_member(db_session, SEED.primary_project, "reviewer")
    assert await _insert_object_as(db_session, reviewer, name) == (
        _SQLSTATE_INSUFFICIENT_PRIVILEGE,
        0,
    )


@pytest.mark.parametrize("role", _WRITERS)
async def test_reviewer_capable_roles_update_object(db_session: AsyncSession, role: str) -> None:
    _file_id, key = await _seed_file(db_session)
    user = await add_member(db_session, SEED.primary_project, role)
    assert await _update_object_as(db_session, user, key) == 1


async def test_viewer_cannot_update_object(db_session: AsyncSession) -> None:
    _file_id, key = await _seed_file(db_session)
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    assert await _update_object_as(db_session, viewer, key) == 0


async def test_outsider_cannot_update_object(db_session: AsyncSession) -> None:
    _file_id, key = await _seed_file(db_session)
    assert await _update_object_as(db_session, SEED.outsider_profile, key) == 0
