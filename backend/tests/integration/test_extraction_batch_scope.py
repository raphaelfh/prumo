"""Batch create re-resolves the scope: a report that left it is refused before anything is written."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.schemas.extraction_batch import CreateExtractionBatchRequest
from app.services import external_selection_service as selection
from app.services import extraction_batch_service as service_module
from app.services.extraction_batch_service import BatchScopeError, ExtractionBatchService
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import make_screening_article, remove_duplicate

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
OWNER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    return scope, (await clone_charms(db, scope.project_id, OWNER)).project_template_id


def _request(
    world: ReviewScope, tpl: UUID, ids: list[UUID], **kw: Any
) -> CreateExtractionBatchRequest:
    return CreateExtractionBatchRequest(
        project_id=world.project_id, template_id=tpl, article_ids=ids, **kw
    )


async def _batch_rows(db: AsyncSession, project_id: UUID) -> int:
    row = await db.execute(
        text("SELECT count(*) FROM public.extraction_batches WHERE project_id = :p"),
        {"p": str(project_id)},
    )
    return int(row.scalar_one())


async def test_in_scope_ids_start_a_batch(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    batch_id = await ExtractionBatchService(db_session).create(
        OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
    )
    assert batch_id is not None and await _batch_rows(db_session, scope.project_id) == 1


async def test_an_id_that_left_the_scope_is_refused_and_named(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    with pytest.raises(BatchScopeError) as exc:
        await ExtractionBatchService(db_session).create(
            OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
        )
    assert exc.value.left_scope == (scope.inclusion_b,)
    assert await _batch_rows(db_session, scope.project_id) == 0


async def test_without_scope_create_is_unchanged(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await ExtractionBatchService(db_session).create(
        OWNER, _request(scope, tpl, [scope.never_enrolled])
    )
    assert await _batch_rows(db_session, scope.project_id) == 1


async def test_a_foreign_article_stays_the_oracle_free_error(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    with pytest.raises(BatchScopeError) as exc:
        await ExtractionBatchService(db_session).create(
            OWNER, _request(scope, tpl, [foreign], scope="included")
        )
    assert exc.value.left_scope == () and "FOREIGN" not in str(exc.value)


async def test_external_scope_batch_covers_the_selection(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await selection.select_articles(
        db_session,
        scope.project_id,
        OWNER,
        ExternalSelectionWrite(article_ids=[scope.never_enrolled], source="Registry"),
    )
    batch_id = await ExtractionBatchService(db_session).create(
        OWNER, _request(scope, tpl, [scope.never_enrolled], scope="external")
    )
    assert batch_id is not None and await _batch_rows(db_session, scope.project_id) == 1
    # an in-project report outside the selection is refused and named
    with pytest.raises(BatchScopeError) as exc:
        await ExtractionBatchService(db_session).create(
            OWNER, _request(scope, tpl, [scope.inclusion_a], scope="external")
        )
    assert exc.value.left_scope == (scope.inclusion_a,)


async def test_queued_items_survive_a_scope_change(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    service = ExtractionBatchService(db_session)
    batch_id = await service.create(
        OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
    )
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    rows = await db_session.execute(
        text("SELECT status FROM public.extraction_batch_items WHERE batch_id = :b"),
        {"b": str(batch_id)},
    )
    assert [r[0] for r in rows.all()] == ["queued", "queued"]


async def test_the_scope_is_resolved_under_the_advisory_lock(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    scope, tpl = await _world(db_session)
    calls: list[str] = []
    real_lock, real_resolve = service_module.take_advisory_xact_lock, service_module.resolve_scope

    async def lock(*args: Any, **kwargs: Any) -> Any:
        calls.append("lock")
        return await real_lock(*args, **kwargs)

    async def resolve(*args: Any, **kwargs: Any) -> Any:
        calls.append("resolve")
        return await real_resolve(*args, **kwargs)

    monkeypatch.setattr(service_module, "take_advisory_xact_lock", lock)
    monkeypatch.setattr(service_module, "resolve_scope", resolve)
    await ExtractionBatchService(db_session).create(
        OWNER, _request(scope, tpl, [scope.inclusion_a], scope="included")
    )
    assert calls == ["lock", "resolve"]
