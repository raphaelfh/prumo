"""A published record outlives the deletion of its instance.

The foreign key from ``extraction_published_states`` to ``extraction_instances`` is NO ACTION
DEFERRABLE INITIALLY DEFERRED: deleting an instance that carries a published value fails at
commit, while deleting the article or the project, whose runs take the published rows with them,
passes. ``SET CONSTRAINTS ALL IMMEDIATE`` stands in for the check at commit inside the
savepoint-isolated test session.
"""

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.run_lifecycle_service import RunLifecycleService
from tests.integration.conftest import SEED


async def _fixtures(db: AsyncSession) -> tuple[UUID, UUID, UUID, UUID] | None:
    """Seeded coherent (project, article, template, profile) tuple, or None
    when the autouse seed did not run (mirrors test_run_lifecycle_service)."""
    if (
        await db.execute(
            text("SELECT 1 FROM public.profiles WHERE id = :id"),
            {"id": str(SEED.primary_profile)},
        )
    ).scalar() is None:
        return None
    return (
        SEED.primary_project,
        SEED.primary_article,
        SEED.primary_template,
        SEED.primary_profile,
    )


@pytest.mark.asyncio
async def test_instance_delete_with_published_rows_is_blocked(
    db_session: AsyncSession,
) -> None:
    fx = await _fixtures(db_session)
    if fx is None:
        pytest.skip("Missing fixtures.")
    project_id, article_id, template_id, profile_id = fx

    # Own the run state for this article/template (the suite leaks runs).
    await db_session.execute(
        text(
            "DELETE FROM public.extraction_runs WHERE project_id = :pid "
            "AND article_id = :aid AND template_id = :tid"
        ),
        {"pid": str(project_id), "aid": str(article_id), "tid": str(template_id)},
    )
    svc = RunLifecycleService(db_session)
    run = await svc.create_run(
        project_id=project_id,
        article_id=article_id,
        project_template_id=template_id,
        user_id=profile_id,
    )

    # One published row referencing the seeded instance.
    await db_session.execute(
        text(
            "INSERT INTO public.extraction_published_states "
            "(id, run_id, instance_id, field_id, value, published_at, "
            " published_by, version) "
            "VALUES (gen_random_uuid(), :rid, :iid, :fid, "
            '        \'{"value": "published"}\'::jsonb, now(), :uid, 1)'
        ),
        {
            "rid": str(run.id),
            "iid": str(SEED.primary_instance),
            "fid": str(SEED.primary_field),
            "uid": str(profile_id),
        },
    )
    await db_session.flush()

    # The PostgREST-direct delete path must fail at commit time. The FK is
    # INITIALLY DEFERRED, so the DELETE itself succeeds; SET CONSTRAINTS ALL
    # IMMEDIATE forces the pending check exactly like PostgREST's per-request
    # transaction commit does.
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text("DELETE FROM public.extraction_instances WHERE id = :iid"),
            {"iid": str(SEED.primary_instance)},
        )
        await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    await db_session.rollback()


@pytest.mark.asyncio
async def test_article_delete_with_published_rows_cascades(
    db_session: AsyncSession,
) -> None:
    """The legitimate article delete (cascade diamond) must still work: the
    runs branch cascades the published rows away, so the deferred check
    passes at commit. A plain RESTRICT aborted this path (2026-07-02
    hardening review, reproduced empirically)."""
    fx = await _fixtures(db_session)
    if fx is None:
        pytest.skip("Missing fixtures.")
    project_id, article_id, template_id, profile_id = fx

    await db_session.execute(
        text(
            "DELETE FROM public.extraction_runs WHERE project_id = :pid "
            "AND article_id = :aid AND template_id = :tid"
        ),
        {"pid": str(project_id), "aid": str(article_id), "tid": str(template_id)},
    )
    svc = RunLifecycleService(db_session)
    run = await svc.create_run(
        project_id=project_id,
        article_id=article_id,
        project_template_id=template_id,
        user_id=profile_id,
    )
    await db_session.execute(
        text(
            "INSERT INTO public.extraction_published_states "
            "(id, run_id, instance_id, field_id, value, published_at, "
            " published_by, version) "
            "VALUES (gen_random_uuid(), :rid, :iid, :fid, "
            '        \'{"value": "published"}\'::jsonb, now(), :uid, 1)'
        ),
        {
            "rid": str(run.id),
            "iid": str(SEED.primary_instance),
            "fid": str(SEED.primary_field),
            "uid": str(profile_id),
        },
    )
    await db_session.flush()

    # Article delete cascades instances AND runs→published; the deferred
    # check must pass once forced (no orphaned published rows remain).
    await db_session.execute(
        text("DELETE FROM public.articles WHERE id = :aid"),
        {"aid": str(article_id)},
    )
    await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    remaining = (
        await db_session.execute(
            text("SELECT count(*) FROM public.extraction_published_states WHERE run_id = :rid"),
            {"rid": str(run.id)},
        )
    ).scalar()
    assert remaining == 0
    await db_session.rollback()
