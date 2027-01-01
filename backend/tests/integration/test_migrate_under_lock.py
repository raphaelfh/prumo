"""The boot's upgrade against a table another session holds, on a scratch database."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncGenerator

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy.engine import make_url

from app import migrate
from app.core.config import settings
from app.core.schema_version import image_revisions, read_schema_version
from tests.integration.test_migration_roundtrip import _STUB_SQL, _run_alembic

_SCRATCH = f"prumo_migrate_lock_test_{os.getpid()}"


@pytest_asyncio.fixture
async def scratch_url() -> AsyncGenerator[str, None]:
    admin_url = make_url(str(settings.DATABASE_URL))
    url = admin_url.set(database=_SCRATCH).render_as_string(hide_password=False)
    admin = await asyncpg.connect(dsn=admin_url.render_as_string(hide_password=False))
    try:
        await admin.execute(f"DROP DATABASE IF EXISTS {_SCRATCH} WITH (FORCE)")
        await admin.execute(f"CREATE DATABASE {_SCRATCH}")
        try:
            scratch = await asyncpg.connect(dsn=url)
            await scratch.execute(_STUB_SQL.read_text())
            await scratch.close()
            yield url
        finally:
            await admin.execute(f"DROP DATABASE IF EXISTS {_SCRATCH} WITH (FORCE)")
    finally:
        await admin.close()


async def test_a_held_table_is_waited_for_and_no_connection_is_left(
    scratch_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    await asyncio.to_thread(
        _run_alembic, "upgrade", "0108_review_type_scoping", database_url=scratch_url
    )
    monkeypatch.setattr(settings, "DATABASE_URL", scratch_url)
    monkeypatch.setattr(settings, "DIRECT_DATABASE_URL", None)
    assert read_schema_version(scratch_url).pending == image_revisions().heads

    holder = await asyncpg.connect(dsn=scratch_url)
    held = holder.transaction()
    await held.start()
    await holder.execute("LOCK TABLE public.article_sync_events IN ACCESS SHARE MODE")
    loop = asyncio.get_running_loop()
    left: list[int] = []

    async def connections() -> int:
        return await holder.fetchval(
            "SELECT count(*) FROM pg_stat_activity"
            " WHERE datname = current_database() AND pid <> pg_backend_pid()"
        )

    async def release() -> None:
        # The server ends a closed connection's process a moment after the client hung up.
        deadline = loop.time() + 5
        while await connections() and loop.time() < deadline:
            await asyncio.sleep(0.05)
        left.append(await connections())
        await held.rollback()

    def sleep(_seconds: float) -> None:
        asyncio.run_coroutine_threadsafe(release(), loop).result(timeout=10)

    try:
        assert await asyncio.to_thread(migrate.main, sleep=sleep) == 0
    finally:
        await holder.close()

    assert left == [0]  # one failed attempt, and it closed its connection
    assert read_schema_version(scratch_url).pending == frozenset()
