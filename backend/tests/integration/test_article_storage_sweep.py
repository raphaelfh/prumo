"""``sweep_unregistered_objects`` against the real DB with a fake storage.

It deletes user objects, so each test pins one reason to KEEP an object, plus the
one case that removes.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.infrastructure.storage.base import StorageError, StorageObjectInfo
from app.services.article_storage_sweep_service import (
    cleanup_deleted_articles_objects,
    is_app_generated_name,
    sweep_unregistered_objects,
)
from tests.integration.conftest import SEED

NOW = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
OLD = (NOW - timedelta(hours=25)).isoformat()
YOUNG = (NOW - timedelta(hours=23)).isoformat()
OLD_NAME = "1700000000000-abc123xyz.pdf"
UUID_NAME = f"{'a1' * 16}.pdf"


class FakeStorage:
    """Records ``list_objects`` and ``delete_many``; ``between`` runs after the listing."""

    def __init__(self, objects: dict[str, Sequence[StorageObjectInfo]]) -> None:
        self.objects = objects
        self.listed: list[str] = []
        self.deleted: list[str] = []
        self.between: Callable[[], Awaitable[None]] | None = None
        self.list_error: Exception | None = None
        self.delete_failures: list[str] = []

    async def list_objects(self, bucket: str, prefix: str, **_: object) -> list[StorageObjectInfo]:
        assert bucket == "articles"
        self.listed.append(prefix)
        if self.list_error:
            raise self.list_error
        found = list(self.objects.get(prefix, []))
        if self.between:
            await self.between()
        return found

    async def delete_many(self, bucket: str, paths: Sequence[str]) -> list[str]:
        assert bucket == "articles"
        self.deleted.extend(paths)
        return [p for p in paths if p in self.delete_failures]


async def _article(db: AsyncSession) -> tuple[UUID, UUID]:
    project_id, article_id = SEED.primary_project, uuid4()
    await db.execute(
        text(
            "INSERT INTO public.articles (id, project_id, title, row_version) "
            "VALUES (:id, :pid, 'sweep-probe', 1)"
        ),
        {"id": str(article_id), "pid": str(project_id)},
    )
    return project_id, article_id


async def _register(db: AsyncSession, project_id: UUID, article_id: UUID, key: str) -> None:
    await db.execute(
        text(
            "INSERT INTO public.article_files "
            "(project_id, article_id, file_type, storage_key, file_role) "
            "VALUES (:pid, :aid, 'application/pdf', :key, 'MAIN')"
        ),
        {"pid": str(project_id), "aid": str(article_id), "key": key},
    )


def _obj(name: str, created_at: str | None = OLD) -> StorageObjectInfo:
    return StorageObjectInfo(name=name, created_at=created_at)


async def _sweep(db: AsyncSession, storage: FakeStorage, project_id: UUID, article_id: UUID):
    return await sweep_unregistered_objects(
        db,
        storage,
        project_id=project_id,
        article_id=article_id,
        now=NOW,  # type: ignore[arg-type]
    )


async def test_old_unregistered_app_generated_objects_are_removed(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    storage = FakeStorage({prefix: [_obj(OLD_NAME), _obj(UUID_NAME)]})

    with capture_logs() as logs:
        result = await _sweep(db_session, storage, pid, aid)

    assert storage.deleted == [prefix + OLD_NAME, prefix + UUID_NAME]
    assert storage.listed == [prefix]
    event = next(e for e in logs if e["event"] == "article_storage_sweep")
    assert (event["listed"], event["candidates"], event["removed_count"]) == (2, 2, 2)
    assert event["removed_keys"] == [prefix + OLD_NAME, prefix + UUID_NAME]
    assert len(result.removed) == 2


async def test_a_registered_key_is_kept(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    await _register(db_session, pid, aid, prefix + OLD_NAME)
    storage = FakeStorage({prefix: [_obj(OLD_NAME), _obj(UUID_NAME)]})

    await _sweep(db_session, storage, pid, aid)

    assert storage.deleted == [prefix + UUID_NAME]


async def test_a_young_object_is_kept(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage({f"{pid}/{aid}/": [_obj(OLD_NAME, YOUNG)]})
    await _sweep(db_session, storage, pid, aid)
    assert storage.deleted == []


@pytest.mark.parametrize("created_at", [None, "", "yesterday", "2026-12-01T00:00:00"])
async def test_a_missing_unreadable_or_zoneless_timestamp_is_kept(
    db_session: AsyncSession, created_at: str | None
) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage({f"{pid}/{aid}/": [_obj(OLD_NAME, created_at)]})
    await _sweep(db_session, storage, pid, aid)
    assert storage.deleted == []


@pytest.mark.parametrize(
    "name",
    [
        "Smith 2020 - Trial.pdf",  # legacy Zotero key made from a human filename
        "relatório.pdf",
        "1700000000000-abc.pdf.bak",
        "1700000000000-ABC.pdf",
        "17000000000-abc.pdf",
        f"{'A1' * 16}.pdf",
        f"{'a1' * 15}.pdf",
        "",
    ],
)
async def test_a_name_this_app_never_generates_is_kept(db_session: AsyncSession, name: str) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage({f"{pid}/{aid}/": [_obj(name)]})
    await _sweep(db_session, storage, pid, aid)
    assert storage.deleted == []


async def test_an_nfd_variant_of_a_registered_human_name_is_kept(db_session: AsyncSession) -> None:
    """The row holds the NFC spelling; storage lists the NFD one: no string equality, but kept."""
    pid, aid = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    nfc = unicodedata.normalize("NFC", "relatório-é.pdf")
    nfd = unicodedata.normalize("NFD", nfc)
    assert nfc != nfd
    await _register(db_session, pid, aid, prefix + nfc)
    storage = FakeStorage({prefix: [_obj(nfd)]})

    await _sweep(db_session, storage, pid, aid)

    assert storage.deleted == []
    assert not is_app_generated_name(nfd)


async def test_a_row_registered_between_listing_and_delete_is_kept(
    db_session: AsyncSession,
) -> None:
    pid, aid = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    storage = FakeStorage({prefix: [_obj(OLD_NAME), _obj(UUID_NAME)]})

    async def register_meanwhile() -> None:
        await _register(db_session, pid, aid, prefix + OLD_NAME)

    storage.between = register_meanwhile

    await _sweep(db_session, storage, pid, aid)

    assert storage.deleted == [prefix + UUID_NAME]


async def test_only_this_articles_prefix_is_listed(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    other = uuid4()
    storage = FakeStorage(
        {
            f"{pid}/{aid}/": [],
            f"{pid}/{other}/": [_obj(OLD_NAME)],
            f"{uuid4()}/{aid}/": [_obj(OLD_NAME)],
        }
    )
    await _sweep(db_session, storage, pid, aid)
    assert storage.listed == [f"{pid}/{aid}/"]
    assert storage.deleted == []


async def test_a_row_of_another_article_protects_the_object(db_session: AsyncSession) -> None:
    """ANY row keeps an object: a legacy row of another article may point into this folder.

    The read is unscoped on purpose; it can only keep files.
    """
    pid, aid = await _article(db_session)
    _, other = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    await _register(db_session, pid, other, prefix + OLD_NAME)
    storage = FakeStorage({prefix: [_obj(OLD_NAME), _obj(UUID_NAME)]})
    await _sweep(db_session, storage, pid, aid)
    assert storage.deleted == [prefix + UUID_NAME]


async def test_the_sweep_stops_when_the_article_is_not_in_that_project(
    db_session: AsyncSession,
) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage(
        {f"{pid}/{aid}/": [_obj(OLD_NAME)], f"{SEED.secondary_project}/{aid}/": [_obj(OLD_NAME)]}
    )
    with capture_logs() as logs:
        await _sweep(db_session, storage, SEED.secondary_project, aid)
        await _sweep(db_session, storage, pid, uuid4())
    assert storage.listed == []
    assert storage.deleted == []
    assert [e["event"] for e in logs] == ["article_storage_sweep_skipped"] * 2


async def test_a_storage_listing_error_is_logged_and_never_raised(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage({})
    storage.list_error = StorageError("down", "articles", "p")
    with capture_logs() as logs:
        result = await _sweep(db_session, storage, pid, aid)
    assert storage.deleted == []
    assert result.removed == ()
    assert [e["event"] for e in logs] == ["article_storage_sweep_failed"]


async def test_a_database_error_is_logged_and_nothing_is_deleted(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    storage = FakeStorage({f"{pid}/{aid}/": [_obj(OLD_NAME)]})

    class BrokenDb:
        async def execute(self, *_: object, **__: object) -> None:
            raise RuntimeError("db down")

    with capture_logs() as logs:
        await sweep_unregistered_objects(
            BrokenDb(),
            storage,
            project_id=pid,
            article_id=aid,
            now=NOW,  # type: ignore[arg-type]
        )
    assert storage.deleted == []
    assert [e["event"] for e in logs] == ["article_storage_sweep_failed"]


async def test_a_failed_removal_is_reported_not_raised(db_session: AsyncSession) -> None:
    pid, aid = await _article(db_session)
    prefix = f"{pid}/{aid}/"
    storage = FakeStorage({prefix: [_obj(OLD_NAME)]})
    storage.delete_failures = [prefix + OLD_NAME]
    result = await _sweep(db_session, storage, pid, aid)
    assert result.removed == ()
    assert result.failed == (prefix + OLD_NAME,)


# --- the cleanup that follows an article delete: no age rule, but the article must be gone ---


async def _cleanup(db: AsyncSession, storage: FakeStorage, pid: UUID, ids: list[UUID]):
    return await cleanup_deleted_articles_objects(
        db,
        storage,
        project_id=pid,
        article_ids=ids,  # type: ignore[arg-type]
    )


async def test_cleanup_removes_generated_leftovers_of_a_gone_article_whatever_their_age(
    db_session: AsyncSession,
) -> None:
    pid, gone = SEED.primary_project, uuid4()
    prefix = f"{pid}/{gone}/"
    storage = FakeStorage(
        {prefix: [_obj(OLD_NAME, YOUNG), _obj(UUID_NAME, None), _obj("Smith 2020.pdf")]}
    )
    await _cleanup(db_session, storage, pid, [gone])
    assert storage.deleted == [prefix + OLD_NAME, prefix + UUID_NAME]


async def test_cleanup_keeps_a_key_that_still_has_a_row_anywhere(db_session: AsyncSession) -> None:
    pid, gone = SEED.primary_project, uuid4()
    _, holder = await _article(db_session)
    prefix = f"{pid}/{gone}/"
    await _register(db_session, pid, holder, prefix + OLD_NAME)
    storage = FakeStorage({prefix: [_obj(OLD_NAME), _obj(UUID_NAME)]})
    await _cleanup(db_session, storage, pid, [gone])
    assert storage.deleted == [prefix + UUID_NAME]


async def test_cleanup_skips_an_article_whose_row_still_exists(db_session: AsyncSession) -> None:
    pid, alive = await _article(db_session)
    storage = FakeStorage({f"{pid}/{alive}/": [_obj(OLD_NAME)]})
    with capture_logs() as logs:
        await _cleanup(db_session, storage, pid, [alive])
    assert storage.listed == []
    assert storage.deleted == []
    assert [e["event"] for e in logs] == ["article_storage_cleanup_skipped"]


async def test_cleanup_swallows_a_storage_error_and_goes_on_with_the_next_article(
    db_session: AsyncSession,
) -> None:
    pid, first, second = SEED.primary_project, uuid4(), uuid4()
    storage = FakeStorage({f"{pid}/{second}/": [_obj(OLD_NAME)]})
    real = storage.list_objects

    async def flaky(bucket: str, prefix: str, **kw: object) -> list[StorageObjectInfo]:
        if prefix.endswith(f"{first}/"):
            raise StorageError("down", bucket, prefix)
        return await real(bucket, prefix, **kw)

    storage.list_objects = flaky  # type: ignore[method-assign]
    with capture_logs() as logs:
        await _cleanup(db_session, storage, pid, [first, second])
    assert storage.deleted == [f"{pid}/{second}/{OLD_NAME}"]
    assert "article_storage_cleanup_failed" in [e["event"] for e in logs]
